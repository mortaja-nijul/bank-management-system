import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { pool } from '../server/db';
import { catchUp } from '../server/services/calendar';
import { checkLedger } from '../server/services/ledger';
import { instalments } from '../server/services/loans';
import { codeAt, decrypt, encrypt, stepNow, toBase32 } from '../server/services/two-step';
import { account, app, balance, cash, login, papers, PASSWORD, PIN, type Login } from './helpers';

afterEach(async () => expect(await checkLedger(pool)).toMatchObject({ ok: true, total: 0 }));
const post = (who: Login, url: string, body: object = {}) => who.agent.post(url).set('Idempotency-Key', randomUUID()).send({ pin: PIN, ...body });

describe('cheques', () => {
  async function withBook(taka = 200_000) {
    const [writer, receiver, teller] = [await login('customer'), await login('customer'), await login('teller')];
    await pool.query(`UPDATE users SET full_name = 'Rahim Uddin' WHERE id = $1`, [receiver.id]);
    const [from, to] = [await account(writer.id, taka), await account(receiver.id, 0)];
    const { id } = (await post(writer, '/api/my/cheque-books', { accountId: from.id, leaves: 10 }).expect(201)).body;
    await post(writer, '/api/my/cheque-books', { accountId: from.id, leaves: 10 }).expect(409);
    await teller.agent.post(`/api/staff/cheque-books/${id}/decision`).send({ approve: true }).expect(200);
    const numbers: number[] = (await writer.agent.get('/api/my/cheques')).body.cheques.map((q: any) => q.number).sort();
    expect(numbers).toHaveLength(10);
    const pay = (number: number, amount: string, target = to.account_number) => teller.agent.post('/api/staff/cheques/pay').send({ number, amount, toAccountNumber: target });
    return { writer, receiver, teller, from, to, numbers, pay };
  }
  it('a cheque is paid once, also when two counters take it together', async () => {
    const { from, to, numbers, pay } = await withBook();
    expect((await Promise.all([pay(numbers[0], '3000'), pay(numbers[0], '3000')])).map((r) => r.status).sort()).toEqual([201, 409]);
    expect([await balance(from.id), await balance(to.id)]).toEqual([197_000, 3_000]);
  });
  it('a stopped cheque cannot be used', async () => {
    const { writer, from, numbers, pay } = await withBook();
    await writer.agent.post(`/api/my/cheques/${numbers[1]}/stop`).expect(200);
    await pay(numbers[1], '100').expect(409);
    expect(await balance(from.id)).toBe(200_000);
  });
  it('a large cheque needs positive pay, and a changed amount or name is refused', async () => {
    const { writer, from, to, numbers, pay } = await withBook();
    await pay(numbers[2], '50000').expect(422);
    await post(writer, `/api/my/cheques/${numbers[2]}/tell`, { amount: '50000', payee: 'rahim  uddin' }).expect(200);
    await pay(numbers[2], '90000').expect(422); // someone changed the amount
    expect((await writer.agent.get('/api/notifications')).body[0].message).toContain('was refused');
    const thief = await login('customer');
    await pay(numbers[2], '50000', (await account(thief.id)).account_number).expect(422); // someone changed the name
    await pay(numbers[2], '50000').expect(201);
    expect([await balance(from.id), await balance(to.id)]).toEqual([150_000, 50_000]);
  });
  it('without enough balance it comes back, nothing moves, and the customer is told', async () => {
    const { writer, from, numbers, pay } = await withBook(500);
    await pay(numbers[0], '600').expect(422);
    expect(await balance(from.id)).toBe(500);
    expect((await writer.agent.get('/api/my/credit-history')).body).toMatchObject({ returned_cheques: 1, grade: 'fair' });
  });
  it('the emergency lock stops cheques, and nobody can stop another person’s cheque', async () => {
    const { writer, receiver, numbers, pay } = await withBook();
    await receiver.agent.post(`/api/my/cheques/${numbers[0]}/stop`).expect(404);
    await writer.agent.post('/api/my/lock').expect(200);
    await pay(numbers[0], '100').expect(423);
  });
});

describe('two-step login', () => {
  it('matches the examples in RFC 6238', async () => {
    const secret = toBase32(new TextEncoder().encode('12345678901234567890'));
    for (const [seconds, code] of [[59, '287082'], [1111111109, '081804'], [1234567890, '005924'], [20000000000, '353130']] as const) expect(await codeAt(secret, Math.floor(seconds / 30))).toBe(code);
  });
  async function withTwoStep() {
    const c = await login('customer');
    const { secret } = (await c.agent.post('/api/my/two-step/start').expect(200)).body;
    await c.agent.post('/api/my/two-step/confirm').send({ code: '000000' === await codeAt(secret, stepNow()) ? '111111' : '000000' }).expect(403);
    const { recoveryCodes } = (await c.agent.post('/api/my/two-step/confirm').send({ code: await codeAt(secret, stepNow()) }).expect(200)).body;
    const start = async () => { const agent = request.agent(app); expect((await agent.post('/api/auth/login').send({ email: c.email, password: PASSWORD }).expect(200)).body).toEqual({ needsCode: true }); return agent; };
    return { c, secret, recoveryCodes: recoveryCodes as string[], start };
  }
  it('the password alone opens nothing', async () => {
    const { start } = await withTwoStep();
    const agent = await start();
    await agent.get('/api/auth/me').expect(401);
    await agent.get('/api/my/accounts').expect(401);
  });
  it('the right code logs in, and the same code never works twice', async () => {
    const { secret, start } = await withTwoStep();
    const code = await codeAt(secret, stepNow() + 1); // the setup already used the current one
    const [a, b] = [await start(), await start()];
    await a.post('/api/auth/code').send({ code }).expect(200);
    await a.get('/api/auth/me').expect(200);
    await b.post('/api/auth/code').send({ code }).expect(401);
  });
  it('a recovery code works once', async () => {
    const { recoveryCodes, start } = await withTwoStep();
    await (await start()).post('/api/auth/code').send({ code: recoveryCodes[0] }).expect(200);
    await (await start()).post('/api/auth/code').send({ code: recoveryCodes[0] }).expect(401);
  });
  it('five wrong codes make the thief wait', async () => {
    const { start } = await withTwoStep();
    const agent = await start();
    for (let i = 0; i < 5; i++) await agent.post('/api/auth/code').send({ code: 'zzzzzzzzzz' }).expect(401);
    await agent.post('/api/auth/code').send({ code: 'zzzzzzzzzz' }).expect(429);
  });
  it('a code without a password first is refused', async () => { await request(app).post('/api/auth/code').send({ code: '123456' }).expect(401); });
  it('turning it off needs the password and a code, and the secret is stored encrypted', async () => {
    const { c, secret, recoveryCodes } = await withTwoStep();
    const stored = (await pool.query('SELECT totp_secret FROM users WHERE id = $1', [c.id])).rows[0].totp_secret;
    expect(stored).not.toContain(secret);
    expect(await decrypt(await encrypt(secret))).toBe(secret);
    await c.agent.post('/api/my/two-step/off').send({ password: 'wrong', code: recoveryCodes[1] }).expect(403);
    await c.agent.post('/api/my/two-step/off').send({ password: PASSWORD, code: recoveryCodes[2] }).expect(200);
    await request(app).post('/api/auth/login').send({ email: c.email, password: PASSWORD }).expect(200, { ok: true });
  });
});

describe('monthly loan instalments', () => {
  it('the lines always add up to the total', () => {
    for (const [total, months] of [[109_000_00, 12], [100_01, 3], [7, 5], [61_234_57, 37]]) {
      const lines = instalments(total, months);
      expect(lines.reduce((a, b) => a + b, 0)).toBe(total);
      expect(lines.length).toBeLessThanOrEqual(months);
    }
  });
  async function withLoan(startTaka: number) {
    const [c, officer, manager] = [await login('customer'), await login('loan_officer'), await login('manager')];
    const acc = await account(c.id, startTaka);
    await pool.query(`UPDATE bank_calendar SET offset_days = '2027-01-10'::date - (now() AT TIME ZONE 'Asia/Dhaka')::date, last_day = '2027-01-10'`);
    const { id } = (await post(c, '/api/my/loans', { accountId: acc.id, amount: '12000', months: 12, purpose: 'Books for school' }).expect(201)).body; // 12,000 + 9% = 13,080
    await officer.agent.post(`/api/staff/loans/${id}/review`).send({ approve: true, note: 'Income is enough' }).expect(200);
    await manager.agent.post(`/api/staff/loans/${id}/decision`).send({ approve: true }).expect(200);
    const loan = async () => (await c.agent.get('/api/my/loans')).body[0];
    return { c, acc, id, loan, officer };
  }
  it('takes 1,090 each month and ends at exactly zero', async () => {
    const { acc, loan, c } = await withLoan(5_000);
    expect((await loan()).instalments).toHaveLength(12);
    await catchUp(31);
    expect(await balance(acc.id)).toBe(15_910);
    await catchUp(334);
    expect(await loan()).toMatchObject({ outstanding: 0, status: 'repaid' });
    expect(await balance(acc.id)).toBe(3_920); // 5,000 + 12,000 - 13,080
    expect((await c.agent.get('/api/my/credit-history')).body).toMatchObject({ paid_on_time: 12, grade: 'good' });
  });
  it('paying early covers the next months, and nothing is taken twice', async () => {
    const { c, acc, id, loan } = await withLoan(0);
    await post(c, `/api/my/loans/${id}/repayments`, { amount: '1500' }).expect(201);
    await catchUp(31); // the first 1,090 is already paid
    expect(await balance(acc.id)).toBe(10_500);
    await catchUp(28); // 1,090 - 410 = 680 is still open for March
    expect(await balance(acc.id)).toBe(9_820);
    expect((await loan()).outstanding).toBe(10_900_00);
  });
  it('a missed month is late, is taken when money comes, and stays in the history', async () => {
    const { c, acc, id, officer, loan } = await withLoan(0);
    await pool.query(`INSERT INTO accounts (user_id, type, status) VALUES ($1, 'current', 'active')`, [c.id]);
    const other = (await pool.query('SELECT account_number FROM accounts WHERE user_id = $1 ORDER BY id DESC LIMIT 1', [c.id])).rows[0].account_number;
    await post(c, '/api/my/transfers', { fromAccountId: acc.id, toAccountNumber: other, amount: '12000' }).expect(201);
    await catchUp(33);
    expect((await loan()).instalments[0]).toMatchObject({ paid: 0, was_late: true });
    expect((await officer.agent.get(`/api/staff/credit-history/${c.id}`)).body).toMatchObject({ late_loan: 1, unpaid_now: 1, grade: 'poor' });
    const teller = await login('teller');
    await teller.agent.post('/api/staff/drawer/open').send({ openingCash: '0' }).expect(201);
    await cash(teller, 'deposit', acc, '2000').expect(201);
    await catchUp(1);
    expect(await balance(acc.id)).toBe(910);
    expect((await c.agent.get('/api/my/credit-history')).body).toMatchObject({ late_loan: 1, unpaid_now: 0, grade: 'fair' });
    const eligible = (await c.agent.post('/api/my/cards/eligibility').send({ product: 'teesta', birthDate: '1998-05-20', hasEtin: true, work: 'salaried', monthlyIncome: '50000', monthlyDebt: '0' })).body;
    expect(eligible.checks.find((x: any) => x.rule === 'history').ok).toBe(false);
    expect(id).toBeGreaterThan(0);
  });
});

describe('branches and papers', () => {
  const inBranch = async (role: 'manager' | 'teller', branch: number) => { const who = await login(role); await pool.query('UPDATE users SET branch_id = $2 WHERE id = $1', [who.id, branch]); return who; };
  it('a branch manager sees and changes only the accounts of that branch', async () => {
    const [c, rangpur, bogura, head] = [await login('customer'), await inBranch('manager', 1), await inBranch('manager', 2), await login('manager')];
    const { id } = (await c.agent.post('/api/my/accounts').send({ type: 'savings', branchId: 2 }).expect(201)).body;
    const seen = async (who: Login) => (await who.agent.get('/api/staff/accounts')).body.length;
    expect([await seen(rangpur), await seen(bogura), await seen(head)]).toEqual([0, 1, 1]);
    await rangpur.agent.post(`/api/staff/accounts/${id}/status`).send({ status: 'closed', reason: 'Not my branch' }).expect(404);
    await c.agent.post('/api/my/kyc').send(papers).expect(201);
    expect((await rangpur.agent.get('/api/staff/kyc')).body).toEqual([]);
    await rangpur.agent.post(`/api/staff/kyc/${c.id}/decision`).send({ approve: true, note: 'Looks fine' }).expect(409);
    await bogura.agent.post(`/api/staff/kyc/${c.id}/decision`).send({ approve: true, note: 'Looks fine' }).expect(200);
    await bogura.agent.post(`/api/staff/accounts/${id}/status`).send({ status: 'active', reason: 'Papers checked' }).expect(200);
  });
  it('large cash goes to the manager of the teller’s own branch', async () => {
    const [c, teller, rangpur, bogura] = [await login('customer'), await inBranch('teller', 2), await inBranch('manager', 1), await inBranch('manager', 2)];
    const acc = await account(c.id);
    await teller.agent.post('/api/staff/drawer/open').send({ openingCash: '0' }).expect(201);
    const { id } = (await cash(teller, 'deposit', acc, '150000').expect(201)).body;
    expect((await rangpur.agent.get('/api/staff/cash/pending')).body).toEqual([]);
    await rangpur.agent.post(`/api/staff/cash/${id}/decision`).send({ approve: true }).expect(404);
    await bogura.agent.post(`/api/staff/cash/${id}/decision`).send({ approve: true }).expect(200);
    expect(await balance(acc.id)).toBe(150_000);
  });
  it('keeps only the last 4 digits of a national ID, and refuses a child', async () => {
    const c = await login('customer');
    await c.agent.post('/api/my/kyc').send({ ...papers, birthDate: '2015-01-01' }).expect(400);
    await c.agent.post('/api/my/kyc').send({ ...papers, nid: '12345' }).expect(400);
    await c.agent.post('/api/my/kyc').send(papers).expect(201);
    expect(JSON.stringify((await pool.query('SELECT * FROM kyc')).rows)).not.toContain(papers.nid);
    expect((await c.agent.get('/api/my/kyc')).body.papers).toMatchObject({ nid_last4: '7890', status: 'submitted' });
  });
});
