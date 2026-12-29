import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { pool } from '../server/db';
import { catchUp } from '../server/services/calendar';
import { addMonths, nextWorkingDay } from '../server/services/daily';
import { checkLedger } from '../server/services/ledger';
import { checksum, makeQr, readQr } from '../server/services/qr';
import { account, balance, login, PIN, send, type Login } from './helpers';

afterEach(async () => expect(await checkLedger(pool)).toMatchObject({ ok: true, total: 0, plansMatch: true }));

const post = (who: Login, url: string, body: object = {}, key: string = randomUUID()) => who.agent.post(url).set('Idempotency-Key', key).send({ pin: PIN, ...body });
const bill = { kind: 'bill', name: 'Electricity', number: '12345678' };
const bank = { kind: 'bank', name: 'Karatoa Bank', number: '1234567890', network: 'npsb' };
const wallet = { kind: 'wallet', number: '01712345678' };
/** Puts the bank's calendar on a chosen date, with all earlier work done. */
export async function setDay(day: string) {
  await pool.query(`UPDATE bank_calendar SET offset_days = $1::date - (now() AT TIME ZONE 'Asia/Dhaka')::date, last_day = $1`, [day]);
}
async function customer(taka = 500_000) {
  const c = await login('customer');
  const acc = await account(c.id, taka);
  const pay = (body: object, amount: string, key?: string) => post(c, '/api/my/payments', { accountId: acc.id, ...body, amount }, key);
  const statuses = async () => (await pool.query('SELECT status FROM payments WHERE user_id = $1 ORDER BY id', [c.id])).rows.map((r) => r.status);
  return { c, acc, pay, statuses };
}

describe('dates', () => {
  it('skips Friday and Saturday', () => {
    expect(nextWorkingDay('2026-12-30')).toBe('2026-12-31'); // Wednesday -> Thursday
    expect(nextWorkingDay('2026-12-31')).toBe('2027-01-03'); // Thursday -> Sunday
  });
  it('a plan from the 31st uses the last day of a short month, then the 31st again', () => {
    expect([1, 2, 3].map((n) => addMonths('2027-01-31', n))).toEqual(['2027-02-28', '2027-03-31', '2027-04-30']);
    expect(addMonths('2026-12-29', 1)).toBe('2027-01-29');
  });
});

describe('paying outside the bank', () => {
  it('a bill, a recharge and a small wallet payment go through at once', async () => {
    const { acc, pay, statuses } = await customer(10_000);
    await pay(bill, '1200').expect(201);
    await pay({ kind: 'recharge', name: 'Prepaid', number: '01812345678' }, '50').expect(201);
    await pay(wallet, '500').expect(201);
    expect(await statuses()).toEqual(['completed', 'completed', 'completed']);
    expect(await balance(acc.id)).toBe(8_250);
  });
  it('refuses wrong numbers and amounts outside the limits', async () => {
    const { pay } = await customer();
    await pay({ ...wallet, number: '0171234567' }, '500').expect(400);
    await pay({ kind: 'recharge', name: 'Prepaid', number: '01812345678' }, '19').expect(422);
    await pay({ kind: 'recharge', name: 'Prepaid', number: '01812345678' }, '5001').expect(422);
    await pay({ ...bill, name: 'My cousin' }, '100').expect(400);
    await pay(wallet, '50001').expect(422);
    await pay(bank, '300001').expect(422);
    await pay({ ...bank, network: 'rtgs' }, '99999').expect(422);
  });
  it('takes the fee with the payment, or takes nothing', async () => {
    const { acc, pay } = await customer(1_000);
    await pay(bank, '995').expect(422); // 995 + 10 fee is more than 1,000
    expect(await balance(acc.id)).toBe(1_000);
    await pay(bank, '990').expect(201);
    expect(await balance(acc.id)).toBe(0);
  });
  it('RTGS works on Sunday and is closed on Friday', async () => {
    const { acc, pay } = await customer();
    await setDay('2027-01-01');
    await pay({ ...bank, network: 'rtgs' }, '100000').expect(422);
    await setDay('2027-01-03');
    const held = await pay({ ...bank, network: 'rtgs' }, '100000').expect(201);
    expect(held.body.status).toBe('under_review'); // a new recipient and a large amount
    expect(await balance(acc.id)).toBe(500_000);
  });
  it('BEFTN arrives on the next working day, and comes back when the account does not exist', async () => {
    const { acc, pay, statuses } = await customer(50_000);
    await setDay('2026-12-31'); // Thursday
    await pay({ ...bank, network: 'beftn' }, '7000').expect(201);
    await pay({ ...bank, network: 'beftn', number: '9000000001' }, '3000').expect(201);
    expect(await balance(acc.id)).toBe(40_000);
    await catchUp(2); // Saturday
    expect(await statuses()).toEqual(['processing', 'processing']);
    await catchUp(1); // Sunday
    expect(await statuses()).toEqual(['completed', 'returned']);
    expect(await balance(acc.id)).toBe(43_000);
    await catchUp(5);
    expect(await balance(acc.id)).toBe(43_000); // it comes back only once
  });
  it('a double click pays once', async () => {
    const { acc, pay } = await customer(1_000);
    const key = randomUUID();
    expect((await Promise.all([pay(bill, '400', key), pay(bill, '400', key)])).map((r) => r.status)).toEqual([201, 201]);
    expect(await balance(acc.id)).toBe(600);
    await pay(bill, '500', key).expect(409);
  });
  it('two accounts of one customer still share one daily limit', async () => {
    const { c, acc } = await customer(2_000_000);
    const second = await account(c.id, 2_000_000);
    await setDay('2027-01-03');
    const rtgs = (id: number) => post(c, '/api/my/payments', { ...bank, network: 'rtgs', accountId: id, amount: '600000' });
    expect((await Promise.all([rtgs(acc.id), rtgs(second.id)])).map((r) => r.status).sort()).toEqual([201, 422]);
  });
  it('another customer’s account cannot pay', async () => {
    const [a, b] = [await customer(1_000), await customer(1_000)];
    await post(a.c, '/api/my/payments', { ...bill, accountId: b.acc.id, amount: '10' }).expect(404);
  });
  it('a paused service and the emergency lock both stop payments', async () => {
    const { c, pay } = await customer();
    await pool.query(`UPDATE services SET is_active = false WHERE name = 'payments'`);
    await pay(bill, '100').expect(503);
    await pool.query(`UPDATE services SET is_active = true`);
    await c.agent.post('/api/my/lock').expect(200);
    await pay(bill, '100').expect(423);
  });
});

describe('a thief cannot go around the safety check', () => {
  it('holds a large amount to a new wallet or bank, also when it is split', async () => {
    const { acc, pay, statuses } = await customer();
    await pay(wallet, '15000').expect(201);
    await pay(wallet, '5001').expect(201);
    await pay(bank, '20001').expect(201);
    expect(await statuses()).toEqual(['completed', 'under_review', 'under_review']);
    expect(await balance(acc.id)).toBe(485_000);
  });
  it('only the risk officer releases it, once, and the money moves then', async () => {
    const { acc, pay, statuses } = await customer(100_000);
    await pay(bank, '50000').expect(201);
    const risk = await login('risk_officer');
    const held = (await risk.agent.get('/api/staff/risk/payments')).body[0];
    const both = await Promise.all([1, 2].map(() => risk.agent.post(`/api/staff/risk/payments/${held.id}/decision`).send({ approve: true, note: 'Customer confirmed by phone' })));
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await statuses()).toEqual(['completed']);
    expect(await balance(acc.id)).toBe(49_990);
  });
  it('the emergency lock stops what is still waiting', async () => {
    const { c, acc, pay, statuses } = await customer(100_000);
    await pay(bank, '50000').expect(201);
    await c.agent.post('/api/my/lock').expect(200);
    expect(await statuses()).toEqual(['rejected']);
    expect(await balance(acc.id)).toBe(100_000);
  });
});

describe('Bangla QR', () => {
  const shop = { id: 'BNB1001', name: 'Bogura Doi Ghar', city: 'Bogura' };
  it('matches the known checksum example', () => expect(checksum('123456789')).toBe('29B1'));
  it('reads back what it makes', () => expect(readQr(makeQr(shop, '1250.00'))).toEqual({ ...shop, amount: '1250.00' }));
  it('refuses a changed code', () => {
    const code = makeQr(shop, '1250.00');
    expect(() => readQr(code.replace('1250.00', '9250.00'))).toThrow('damaged');
    expect(() => readQr(code.replace('Bogura Doi Ghar', 'Bogura Doi Thif'))).toThrow('damaged');
    for (const bad of ['', '6304', 'hello', '000201', `99${'9'.repeat(40)}`]) expect(() => readQr(bad)).toThrow();
    const long = '0099016304'; expect(() => readQr(long + checksum(long))).toThrow('cannot be read');
  });
  it('the amount in the code cannot be changed when paying', async () => {
    const { c, acc } = await customer(5_000);
    const code = makeQr(shop, '1250.00');
    await post(c, '/api/my/qr/pay', { code, accountId: acc.id, amount: '1' }).expect(409);
    await post(c, '/api/my/qr/pay', { code, accountId: acc.id, amount: '1250' }).expect(201);
    expect(await balance(acc.id)).toBe(3_750);
  });
});

describe('payments on a date', () => {
  it('pays every month, tells the customer when it cannot, and tries again next month', async () => {
    const { c, acc } = await customer(2_500);
    await setDay('2027-01-10');
    await post(c, '/api/my/schedules', { ...bill, accountId: acc.id, amount: '1000', repeat: 'month', firstDay: '2027-01-31' }).expect(201);
    await catchUp(20); expect(await balance(acc.id)).toBe(2_500);
    await catchUp(1); expect(await balance(acc.id)).toBe(1_500);
    await catchUp(28); expect(await balance(acc.id)).toBe(500); // 28 February
    await catchUp(31); expect(await balance(acc.id)).toBe(500); // 31 March: not enough
    expect((await c.agent.get('/api/notifications')).body.some((n: any) => n.message.includes('was not made on 2027-03-31'))).toBe(true);
    expect((await c.agent.get('/api/my/payments')).body.schedules[0]).toMatchObject({ status: 'active', next_day: '2027-04-30' });
  });
  it('a one-time transfer runs once, also with two servers', async () => {
    const [a, b] = [await customer(1_000), await customer(0)];
    await setDay('2027-01-10');
    await post(a.c, '/api/my/schedules', { kind: 'transfer', accountId: a.acc.id, toAccountNumber: b.acc.account_number, amount: '300', repeat: 'once', firstDay: '2027-01-12' }).expect(201);
    await pool.query('UPDATE bank_calendar SET offset_days = offset_days + 10');
    await Promise.all([catchUp(), catchUp()]);
    expect([await balance(a.acc.id), await balance(b.acc.id)]).toEqual([700, 300]);
  });
  it('a schedule cannot skip the safety check or the emergency lock', async () => {
    const { c, acc, statuses } = await customer();
    await setDay('2027-01-10');
    await post(c, '/api/my/schedules', { ...bank, accountId: acc.id, amount: '50000', repeat: 'week', firstDay: '2027-01-11' }).expect(201);
    await catchUp(1);
    expect(await statuses()).toEqual(['under_review']);
    await c.agent.post('/api/my/lock').expect(200);
    await catchUp(7);
    expect(await statuses()).toEqual(['rejected']);
    expect(await balance(acc.id)).toBe(500_000);
  });
  it('refuses today, someone else’s account and someone else’s schedule', async () => {
    const [a, b] = [await customer(), await customer()];
    await setDay('2027-01-10');
    const plan = { ...bill, amount: '10', repeat: 'once' };
    await post(a.c, '/api/my/schedules', { ...plan, accountId: a.acc.id, firstDay: '2027-01-10' }).expect(409);
    await post(a.c, '/api/my/schedules', { ...plan, accountId: b.acc.id, firstDay: '2027-01-20' }).expect(404);
    const mine = (await post(b.c, '/api/my/schedules', { ...plan, accountId: b.acc.id, firstDay: '2027-01-20' }).expect(201)).body.id;
    await a.c.agent.delete(`/api/my/schedules/${mine}`).expect(404);
    await b.c.agent.delete(`/api/my/schedules/${mine}`).expect(200);
    await catchUp(12);
    expect(await balance(b.acc.id)).toBe(500_000);
  });
});

describe('debit cards', () => {
  async function withCard(taka = 200_000) {
    const { c, acc } = await customer(taka);
    const officer = await login('card_officer');
    const id: number = (await post(c, '/api/my/debit-cards', { accountId: acc.id }).expect(201)).body.id;
    await post(c, '/api/my/debit-cards', { accountId: acc.id }).expect(409);
    await officer.agent.post(`/api/staff/debit-cards/${id}/decision`).send({ approve: true }).expect(200);
    const use = (place: string, amount: string, key?: string) => post(c, `/api/my/debit-cards/${id}/use`, { place, amount }, key);
    await use('atm', '500').expect(409); // not active yet
    await post(c, `/api/my/debit-cards/${id}/status`, { action: 'activate' }).expect(200);
    return { c, acc, id, use };
  }
  it('takes money at once and keeps the daily limit, also for two uses together', async () => {
    const { acc, use } = await withCard();
    await use('atm', '750').expect(422);
    expect((await Promise.all([use('atm', '30000'), use('atm', '30000')])).map((r) => r.status).sort()).toEqual([201, 422]);
    await use('shop', '1200').expect(201);
    expect(await balance(acc.id)).toBe(168_800);
  });
  it('online is off until the customer switches it on, and turning it on needs the PIN', async () => {
    const { c, id, use } = await withCard();
    await use('online', '100').expect(422);
    await c.agent.post(`/api/my/debit-cards/${id}/switch`).send({ place: 'online', on: true }).expect(400);
    await post(c, `/api/my/debit-cards/${id}/switch`, { place: 'online', on: true }).expect(200);
    await use('online', '100').expect(201);
    await c.agent.post(`/api/my/debit-cards/${id}/switch`).send({ place: 'online', on: false }).expect(200);
    await use('online', '100').expect(422);
  });
  it('lost, locked and emergency lock stop the card; a double click counts once', async () => {
    const { c, acc, id, use } = await withCard();
    const key = randomUUID();
    await Promise.all([use('shop', '100', key), use('shop', '100', key)]);
    expect(await balance(acc.id)).toBe(199_900);
    await c.agent.post(`/api/my/debit-cards/${id}/status`).send({ action: 'lock' }).expect(200);
    await use('shop', '100').expect(409);
    await post(c, `/api/my/debit-cards/${id}/status`, { action: 'unlock' }).expect(200);
    await c.agent.post('/api/my/lock').expect(200);
    await use('shop', '100').expect(423);
  });
  it('another customer cannot use it', async () => {
    const { id } = await withCard();
    const thief = await login('customer');
    await post(thief, `/api/my/debit-cards/${id}/use`, { place: 'shop', amount: '10' }).expect(404);
    await thief.agent.post(`/api/my/debit-cards/${id}/switch`).send({ place: 'atm', on: false }).expect(404);
  });
});

it('a frozen account cannot pay', async () => {
  const { acc, pay } = await customer();
  await pool.query(`UPDATE accounts SET status = 'frozen' WHERE id = $1`, [acc.id]);
  await pay(bill, '100').expect(409);
});
it('normal transfers still work beside payments', async () => {
  const [a, b] = [await customer(1_000), await customer(0)];
  await send(a.c, a.acc, b.acc, '250').expect(201);
  expect(await balance(b.acc.id)).toBe(250);
});
