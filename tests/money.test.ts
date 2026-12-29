import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { pool } from '../server/db';
import { checkLedger } from '../server/services/ledger';
import { account, balance, cash, login, PIN, papers, send } from './helpers';

// After every single test the books must still add up.
afterEach(async () => expect(await checkLedger(pool)).toMatchObject({ ok: true, total: 0 }));

async function twoCustomers(taka = 1000) {
  const [a, b] = [await login('customer'), await login('customer')];
  return { a, b, from: await account(a.id, taka), to: await account(b.id) };
}
const statuses = (results: { status: number }[]) => results.map((r) => r.status).sort();

describe('transfers', () => {
  it('moves the exact amount, including paisa', async () => {
    const { a, from, to } = await twoCustomers();
    const res = await send(a, from, to, '250.75').expect(201);
    expect(res.body).toMatchObject({ status: 'completed', amount: 25075 });
    expect([await balance(from.id), await balance(to.id)]).toEqual([749.25, 250.75]);
  });
  it.each(['0', '-5', '1.234', 'abc', '1e3', ''])('refuses the amount "%s"', async (amount) => {
    const { a, from, to } = await twoCustomers();
    await send(a, from, to, amount).expect(400);
    expect(await balance(from.id)).toBe(1000);
  });
  it('allows the whole balance but not one paisa more', async () => {
    const { a, from, to } = await twoCustomers();
    await send(a, from, to, '1000.01').expect(422);
    await send(a, from, to, '1000').expect(201);
    expect(await balance(from.id)).toBe(0);
  });
  it('refuses a frozen sender, a frozen recipient and the same account', async () => {
    const { a, from, to } = await twoCustomers();
    await send(a, from, from, '10').expect(400);
    for (const id of [from.id, to.id]) {
      await pool.query(`UPDATE accounts SET status = 'frozen' WHERE id = $1`, [id]);
      await send(a, from, to, '10').expect(409);
      await pool.query(`UPDATE accounts SET status = 'active' WHERE id = $1`, [id]);
    }
  });
  it('stops at the daily limit', async () => {
    const a = await login('customer');
    const [from, own] = [await account(a.id, 400_000), await account(a.id)];
    for (let i = 0; i < 3; i++) await send(a, from, own, '100000').expect(201);
    await send(a, from, own, '1').expect(422);
  });
});

describe('things that happen at the same moment', () => {
  it('two transfers cannot spend the same money', async () => {
    const { a, from, to } = await twoCustomers();
    expect(statuses(await Promise.all([send(a, from, to, '800'), send(a, from, to, '800')]))).toEqual([201, 422]);
    expect(await balance(from.id)).toBe(200);
  });
  it('a double click sends the money once', async () => {
    const { a, from, to } = await twoCustomers();
    const key = randomUUID();
    const results = await Promise.all(Array.from({ length: 5 }, () => send(a, from, to, '100', key)));
    expect(new Set(results.map((r) => r.body.id)).size).toBe(1);
    expect(await balance(from.id)).toBe(900);
  });
  it('the same key cannot be reused for a different amount', async () => {
    const { a, from, to } = await twoCustomers();
    const key = randomUUID();
    await send(a, from, to, '100', key).expect(201);
    await send(a, from, to, '200', key).expect(409);
  });
  it('A to B and B to A together never block each other', async () => {
    const { a, b, from, to } = await twoCustomers();
    await send(a, from, to, '500').expect(201);
    const results = await Promise.all(Array.from({ length: 10 }, (_, i) => (i % 2 ? send(a, from, to, '1') : send(b, to, from, '1'))));
    expect(results.every((r) => r.status === 201)).toBe(true);
    expect((await balance(from.id)) + (await balance(to.id))).toBe(1000);
  });
});

describe('stolen phone or password', () => {
  it('needs the PIN, and locks it after 3 wrong tries', async () => {
    const { a, from, to } = await twoCustomers();
    for (let i = 0; i < 3; i++) await send(a, from, to, '10', randomUUID(), '00000').expect(403);
    await send(a, from, to, '10').expect(423);
    expect(await balance(from.id)).toBe(1000);
  });
  it('holds a large transfer to a new recipient until a risk officer decides', async () => {
    const { a, from, to } = await twoCustomers(50_000);
    const held = await send(a, from, to, '30000').expect(201);
    expect(held.body.status).toBe('under_review');
    expect(await balance(from.id)).toBe(50_000);
    const risk = await login('risk_officer');
    await risk.agent.post(`/api/staff/risk/transfers/${held.body.id}/decision`).send({ approve: true, note: 'Called the customer' }).expect(200);
    await risk.agent.post(`/api/staff/risk/transfers/${held.body.id}/decision`).send({ approve: true, note: 'Second click' }).expect(409);
    expect([await balance(from.id), await balance(to.id)]).toEqual([20_000, 30_000]);
  });
  it('splitting a large amount into small ones does not avoid the check', async () => {
    const { a, from, to } = await twoCustomers(50_000);
    await send(a, from, to, '19000').expect(201);
    expect((await send(a, from, to, '1500')).body.status).toBe('under_review');
  });
  it('holds a fast series of transfers', async () => {
    const { a, from, to } = await twoCustomers();
    for (let i = 0; i < 3; i++) expect((await send(a, from, to, '10')).body.status).toBe('completed');
    expect((await send(a, from, to, '10')).body.risk_reasons).toEqual(['Many transfers in a few minutes']);
  });
  it('the emergency lock stops waiting and new transfers until the bank unlocks', async () => {
    const { a, from, to } = await twoCustomers(50_000);
    const held = await send(a, from, to, '30000').expect(201);
    expect((await a.agent.post('/api/my/lock').expect(200)).body.stoppedTransfers).toBe(1);
    await send(a, from, to, '10').expect(423);
    const risk = await login('risk_officer');
    await risk.agent.post(`/api/staff/risk/transfers/${held.body.id}/decision`).send({ approve: true, note: 'Trying anyway' }).expect(409);
    await risk.agent.post(`/api/staff/risk/customers/${a.id}/unlock`).send({ note: 'Identity checked' }).expect(200);
    await send(a, from, to, '10').expect(201);
  });
  it('pausing transfers leaves the rest of the bank working', async () => {
    const { a, from, to } = await twoCustomers();
    const risk = await login('risk_officer');
    await risk.agent.post('/api/staff/risk/services/transfers').send({ isActive: false, message: 'Paused for a safety check.' }).expect(200);
    expect((await send(a, from, to, '10').expect(503)).body.error).toBe('Paused for a safety check.');
    await a.agent.get(`/api/my/accounts/${from.id}/entries`).expect(200);
    const teller = await login('teller');
    await teller.agent.post('/api/staff/drawer/open').send({ openingCash: '0' }).expect(201);
    await cash(teller, 'deposit', from, '50').expect(201);
  });
});

describe('dishonest or careless staff', () => {
  async function counter(taka = 0) {
    const [customer, teller, manager] = [await login('customer'), await login('teller'), await login('manager')];
    const acc = await account(customer.id, taka);
    await teller.agent.post('/api/staff/drawer/open').send({ openingCash: '5000' }).expect(201);
    return { customer, teller, manager, acc };
  }
  it('tells the customer about every cash deposit straight away', async () => {
    const { customer, teller, acc } = await counter();
    await cash(teller, 'deposit', acc, '1200').expect(201);
    expect((await customer.agent.get('/api/notifications')).body[0].message).toContain('Cash deposit of BDT 1,200.00');
  });
  it('shows missing cash when the drawer is counted', async () => {
    const { teller, manager, acc } = await counter();
    await cash(teller, 'deposit', acc, '1200').expect(201);
    expect((await teller.agent.post('/api/staff/drawer/close').send({ countedCash: '6000' }).expect(200)).body.difference).toBe(-20000);
    expect((await manager.agent.get('/api/staff/drawers')).body[0].difference).toBe(-20000);
    await cash(teller, 'deposit', acc, '1').expect(409);
  });
  it('large cash waits for a manager, and is paid once', async () => {
    const { teller, manager, acc } = await counter();
    const request = await cash(teller, 'deposit', acc, '100000.01').expect(201);
    expect(request.body.status).toBe('pending');
    expect(await balance(acc.id)).toBe(0);
    await teller.agent.post(`/api/staff/cash/${request.body.id}/decision`).send({ approve: true }).expect(403);
    const both = await Promise.all([1, 2].map(() => manager.agent.post(`/api/staff/cash/${request.body.id}/decision`).send({ approve: true })));
    expect(statuses(both)).toEqual([200, 409]);
    expect(await balance(acc.id)).toBe(100000.01);
  });
  it('cannot pay out more than the account or the drawer holds', async () => {
    const { teller, acc } = await counter(8000);
    await cash(teller, 'withdrawal', acc, '6000').expect(409);
    await cash(teller, 'withdrawal', acc, '5000').expect(201);
    await cash(teller, 'deposit', acc, '1000').expect(201);
    expect(await balance(acc.id)).toBe(4000);
  });
  it('nobody can rewrite history, even with direct database commands', async () => {
    const { acc } = await counter(100);
    for (const table of ['transactions', 'ledger_entries', 'audit_log']) {
      await expect(pool.query(`UPDATE ${table} SET created_at = now()`), table).rejects.toThrow('append-only');
      await expect(pool.query(`DELETE FROM ${table}`), table).rejects.toThrow('append-only');
    }
    expect(await balance(acc.id)).toBe(100);
  });
});

describe('loans', () => {
  it('needs two different people, pays only the applicant, and can be repaid', async () => {
    const [customer, officer, manager] = [await login('customer'), await login('loan_officer'), await login('manager')];
    const acc = await account(customer.id, 2000);
    const form = { accountId: acc.id, amount: '10000', months: 12, purpose: 'Laptop for work', pin: PIN };
    const loan = (await customer.agent.post('/api/my/loans').send(form).expect(201)).body;
    expect(loan.total_payable).toBe(1090000);
    await customer.agent.post('/api/my/loans').send(form).expect(409);
    await manager.agent.post(`/api/staff/loans/${loan.id}/decision`).send({ approve: true }).expect(409); // not reviewed yet
    await officer.agent.post(`/api/staff/loans/${loan.id}/review`).send({ approve: true, note: 'Income checked' }).expect(200);
    await officer.agent.post(`/api/staff/loans/${loan.id}/decision`).send({ approve: true }).expect(403);
    const both = await Promise.all([1, 2].map(() => manager.agent.post(`/api/staff/loans/${loan.id}/decision`).send({ approve: true })));
    expect(statuses(both)).toEqual([200, 409]);
    expect(await balance(acc.id)).toBe(12000);

    const pay = (amount: string, key: string = randomUUID()) => customer.agent.post(`/api/my/loans/${loan.id}/repayments`).set('Idempotency-Key', key).send({ amount, pin: PIN });
    await pay('10900.01').expect(422);
    const key = randomUUID();
    await pay('900', key).expect(201);
    await pay('900', key).expect(201);
    expect((await pay('10000').expect(201)).body).toEqual({ outstanding: 0, status: 'repaid' });
    expect(await balance(acc.id)).toBe(1100);
  });
});

describe('accounts and complaints', () => {
  it('a new account works only after the manager approves it', async () => {
    const [customer, manager, teller] = [await login('customer'), await login('manager'), await login('teller')];
    const acc = (await customer.agent.post('/api/my/accounts').send({ type: 'savings' }).expect(201)).body;
    await teller.agent.post('/api/staff/drawer/open').send({ openingCash: '0' }).expect(201);
    await cash(teller, 'deposit', acc, '100').expect(409);
    const approve = () => manager.agent.post(`/api/staff/accounts/${acc.id}/status`).send({ status: 'active', reason: 'Papers checked' });
    await approve().expect(409); // no papers yet
    await customer.agent.post('/api/my/kyc').send(papers).expect(201);
    await approve().expect(409); // papers not checked yet
    await manager.agent.post(`/api/staff/kyc/${customer.id}/decision`).send({ approve: true, note: 'All papers match' }).expect(200);
    await approve().expect(200);
    await cash(teller, 'deposit', acc, '100').expect(201);
    await manager.agent.post(`/api/staff/accounts/${acc.id}/status`).send({ status: 'closed', reason: 'Customer asked' }).expect(409);
  });
  it('a late complaint goes to the manager by itself', async () => {
    const [customer, support, manager] = [await login('customer'), await login('support'), await login('manager')];
    const c = (await customer.agent.post('/api/complaints').send({ category: 'unauthorised_transaction', subject: 'I did not send this', message: 'Please check it' }).expect(201)).body;
    expect(c.reference).toBe('CMP-000001');
    expect((await support.agent.get('/api/complaints')).body).toHaveLength(1);
    expect((await manager.agent.get('/api/complaints')).body).toHaveLength(0);
    await pool.query(`UPDATE complaints SET due_at = now() - interval '1 hour'`);
    expect((await manager.agent.get('/api/complaints')).body[0].escalated).toBe(true);
    await manager.agent.post(`/api/complaints/${c.id}/resolve`).send({ answer: 'Money returned and login secured' }).expect(200);
    expect((await customer.agent.get(`/api/complaints/${c.id}`)).body.status).toBe('resolved');
  });
  it('support sees contact details but no balance', async () => {
    const customer = await login('customer');
    await account(customer.id, 777);
    const res = await (await login('support')).agent.get('/api/staff/customers').expect(200);
    expect(Object.keys(res.body[0]).sort()).toEqual(['digital_locked', 'email', 'full_name', 'id']);
  });
  it('makes a real PDF statement, with Bangla notes', async () => {
    const { a, from, to } = await twoCustomers();
    await pool.query(`UPDATE users SET full_name = 'আয়েশা রহমান চৌধুরী' WHERE id = $1`, [a.id]); // joined letters need special font parts
    await a.agent.post('/api/my/transfers').set('Idempotency-Key', randomUUID()).send({ fromAccountId: from.id, toAccountNumber: to.account_number, amount: '10', note: 'বাসা ভাড়া Dec 2026', pin: PIN }).expect(201);
    const res = await a.agent.get(`/api/my/accounts/${from.id}/statement.pdf`).buffer(true).parse((r, done) => {
      const parts: Buffer[] = []; r.on('data', (p) => parts.push(p)); r.on('end', () => done(null, Buffer.concat(parts)));
    }).expect(200);
    expect(res.body.subarray(0, 5).toString()).toBe('%PDF-');
  });
});
