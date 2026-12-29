import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { pool } from '../server/db';
import { catchUp } from '../server/services/calendar';
import { checkLedger } from '../server/services/ledger';
import { exciseDutyFor, interestFor, taxOn } from '../server/services/savings';
import { account, balance, login, PIN, type Login } from './helpers';

afterEach(async () => expect(await checkLedger(pool)).toMatchObject({ ok: true, total: 0, plansMatch: true }));

const post = (who: Login, url: string, body: object = {}, key: string = randomUUID()) => who.agent.post(url).set('Idempotency-Key', key).send({ pin: PIN, ...body });
async function setDay(day: string) {
  await pool.query(`UPDATE bank_calendar SET offset_days = $1::date - (now() AT TIME ZONE 'Asia/Dhaka')::date, last_day = $1`, [day]);
}
const plan = async (id: number) => (await pool.query('SELECT * FROM savings_plans WHERE id = $1', [id])).rows[0];
async function saver(taka: number, type = 'current') {
  const c = await login('customer');
  const acc = await account(c.id, taka, type);
  await setDay('2027-01-05');
  const open = (body: object, key?: string) => post(c, '/api/my/savings', { accountId: acc.id, ...body }, key);
  return { c, acc, open };
}

// All expected amounts here were worked out by hand.
describe('the sums', () => {
  it('interest', () => {
    expect(interestFor('fdr', 100_000_00, 12, 8.5)).toBe(8_500_00);       // 100,000 x 8.5% for one year
    expect(interestFor('fdr', 100_000_00, 3, 7.5)).toBe(1_875_00);        // a quarter of 7,500
    expect(interestFor('dps', 1_000_00, 12, 8)).toBe(520_00);             // 1,000 x 8%/12 x (12+11+...+1 = 78)
  });
  it('tax is 10% with proof and 15% without', () => expect([taxOn(8_500_00, true), taxOn(8_500_00, false)]).toEqual([850_00, 1_275_00]));
  it.each([[400_000, 0], [400_001, 150], [500_000, 150], [500_001, 500], [1_000_001, 3_000], [600_000_000, 50_000]])('excise duty for %i taka is %i', (highest, duty) => expect(exciseDutyFor(highest * 100)).toBe(duty * 100));
});

describe('fixed deposit', () => {
  it('pays interest minus tax on the last day, and not one day before', async () => {
    const { acc, open } = await saver(150_000);
    await open({ kind: 'fdr', amount: '100000', months: 3 }).expect(201);
    expect(await balance(acc.id)).toBe(50_000);
    await catchUp(89); // 4 April
    expect(await balance(acc.id)).toBe(50_000);
    await catchUp(1);  // 5 April
    expect(await balance(acc.id)).toBe(151_593.75); // 1,875 interest - 15% tax 281.25
  });
  it('renews the same amount and leaves the interest in the account', async () => {
    const { c, acc, open } = await saver(100_000);
    await c.agent.post('/api/my/tax-return').send({ number: 'TR-2026-001' }).expect(200);
    const { id } = (await open({ kind: 'fdr', amount: '100000', months: 3, autoRenew: true }).expect(201)).body;
    await catchUp(90);
    expect(await balance(acc.id)).toBe(1_687.5); // 1,875 - 10% tax
    expect(await plan(id)).toMatchObject({ status: 'active', held: 100_000_00, renewals: 1, next_day: '2027-07-05' });
    await catchUp(91);
    expect(await balance(acc.id)).toBe(3_375);
  });
  it('closed early earns the lower rate for full months only, and only once', async () => {
    const { c, acc, open } = await saver(100_000);
    const { id } = (await open({ kind: 'fdr', amount: '100000', months: 12 }).expect(201)).body;
    await catchUp(80); // two full months
    const both = await Promise.all([1, 2].map(() => post(c, `/api/my/savings/${id}/close`)));
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await balance(acc.id)).toBe(100_425); // 100,000 x 3% x 2/12 = 500, minus 75 tax
  });
  it('refuses a wrong time, a small amount, too little balance and someone else’s plan', async () => {
    const { open } = await saver(20_000);
    await open({ kind: 'fdr', amount: '10000', months: 5 }).expect(400);
    await open({ kind: 'fdr', amount: '9999', months: 3 }).expect(422);
    await open({ kind: 'fdr', amount: '20001', months: 3 }).expect(422);
    const { id } = (await open({ kind: 'fdr', amount: '10000', months: 3 }).expect(201)).body;
    await post(await login('customer'), `/api/my/savings/${id}/close`).expect(404);
  });
});

describe('monthly savings (DPS)', () => {
  it('takes 12 instalments and pays everything one month after the last', async () => {
    const { acc, open } = await saver(12_000);
    const { id } = (await open({ kind: 'dps', amount: '1000', months: 12 }).expect(201)).body;
    await catchUp(31 + 28 + 31 + 30 + 31 + 30 + 31 + 31 + 30 + 31 + 30); // 5 December: the 12th instalment
    expect(await plan(id)).toMatchObject({ months_paid: 12, held: 12_000_00, status: 'active' });
    expect(await balance(acc.id)).toBe(0);
    await catchUp(31);
    expect(await balance(acc.id)).toBe(12_442); // 12,000 + 520 interest - 78 tax
    expect((await plan(id)).status).toBe('matured');
  });
  it('a missed month moves the end, and three in a row close the plan', async () => {
    const { acc, open } = await saver(2_000);
    const { id } = (await open({ kind: 'dps', amount: '1000', months: 12 }).expect(201)).body;
    await catchUp(31); // February: paid, balance 0
    await catchUp(28); // March: missed
    expect(await plan(id)).toMatchObject({ months_paid: 2, missed_in_row: 1, status: 'active' });
    await catchUp(31 + 30); // April and May: missed
    expect((await plan(id)).status).toBe('closed');
    // Two instalments at 3%: 1,000 x 3%/12 x (2+1) = 7.50, minus 15% tax 1.13 (rounded)
    expect(await balance(acc.id)).toBe(2_006.37);
  });
  it('a double click opens one plan', async () => {
    const { acc, open } = await saver(5_000);
    const key = randomUUID();
    await Promise.all([open({ kind: 'dps', amount: '1000', months: 12 }, key), open({ kind: 'dps', amount: '1000', months: 12 }, key)]);
    expect(await balance(acc.id)).toBe(4_000);
  });
  it('shows the same amount at the end as it really pays', async () => {
    const { c, open } = await saver(12_000);
    const quoted = (await c.agent.post('/api/my/savings/quote').send({ kind: 'dps', amount: '1000', months: 12 }).expect(200)).body;
    expect(quoted).toMatchObject({ paidIn: 12_000_00, interest: 520_00, tax: 78_00, atEnd: 12_442_00 });
    await open({ kind: 'dps', amount: '1000', months: 12 }).expect(201);
  });
});

describe('savings account interest, tax and excise duty', () => {
  it('counts every day and pays on 30 June', async () => {
    const { acc } = await saver(100_000, 'savings');
    await catchUp(175); // 29 June
    expect(await balance(acc.id)).toBe(100_000);
    await catchUp(1);   // 30 June: 176 days x 100,000 x 3% / 365 = 1,446.57, tax 216.99
    expect(await balance(acc.id)).toBe(101_229.58);
  });
  it('a current account earns nothing', async () => {
    const { acc } = await saver(100_000);
    await catchUp(180);
    expect(await balance(acc.id)).toBe(100_000);
  });
  it('excise duty uses the highest balance of the year, once', async () => {
    const { c, acc } = await saver(600_000);
    await post(c, '/api/my/payments', { accountId: acc.id, kind: 'bill', name: 'Electricity', number: '12345678', amount: '100000' }).expect(201);
    await pool.query(`UPDATE bank_calendar SET offset_days = '2027-12-30'::date - (now() AT TIME ZONE 'Asia/Dhaka')::date, last_day = '2027-12-30'`);
    await catchUp(1);
    expect(await balance(acc.id)).toBe(499_500); // highest was 600,000, so Tk 500
    await catchUp(31);
    expect(await balance(acc.id)).toBe(499_500);
  });
  it('a frozen account waits: no interest is lost and nothing breaks', async () => {
    const { acc, open } = await saver(100_000);
    const { id } = (await open({ kind: 'fdr', amount: '50000', months: 3 }).expect(201)).body;
    await pool.query(`UPDATE accounts SET status = 'frozen' WHERE id = $1`, [acc.id]);
    await catchUp(95);
    expect((await plan(id)).status).toBe('active');
    await pool.query(`UPDATE accounts SET status = 'active' WHERE id = $1`, [acc.id]);
    await catchUp(1);
    expect((await plan(id)).status).toBe('matured');
    expect(await balance(acc.id)).toBe(100_796.87); // 937.50 - 140.63 tax (140.625 rounded)
  });
});
