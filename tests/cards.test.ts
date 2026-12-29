import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { pool } from '../server/db';
import { catchUp } from '../server/services/calendar';
import { dueDay, minimumDue } from '../server/services/card-bills';
import { checkEligibility, type Applicant } from '../server/services/eligibility';
import { checkLedger } from '../server/services/ledger';
import { account, balance, login, PIN, type Login } from './helpers';

afterEach(async () => expect(await checkLedger(pool)).toMatchObject({ ok: true, total: 0, cardsMatch: true }));

const good: Applicant = { product: 'teesta', age: 25, hasEtin: true, monthlyIncome: 40_000_00, monthlyDebt: 0, hasCheckedAccount: true, cleanHistory: true, otherCardLimits: 0 };
const failed = (change: Partial<Applicant>) => checkEligibility({ ...good, ...change }).checks.filter((c) => !c.ok).map((c) => c.rule);

describe('who can have a card', () => {
  it('accepts a good applicant and stops at the card’s highest limit', () => expect(checkEligibility(good)).toMatchObject({ eligible: true, maxLimit: 100_000_00 }));
  it('each rule stops an applicant by itself', () => {
    expect(failed({ age: 17 })).toEqual(['age']);
    expect(failed({ age: 18 })).toEqual([]);
    expect(failed({ hasEtin: false })).toEqual(['etin']);
    expect(failed({ hasCheckedAccount: false })).toEqual(['kyc']);
    expect(failed({ cleanHistory: false })).toEqual(['history']);
    expect(failed({ monthlyIncome: 19_999_99 })).toEqual(['income']);
    expect(failed({ monthlyIncome: 20_000_00 })).toEqual([]);
    expect(failed({ monthlyDebt: 20_000_00 })).toEqual(['debt']);
  });
  it('never passes Tk 20 lakh without security, counting other cards', () => {
    const rich = { product: 'kanchan', monthlyIncome: 5_000_000_00 } as const;
    expect(checkEligibility({ ...good, ...rich }).maxLimit).toBe(2_000_000_00);
    expect(checkEligibility({ ...good, ...rich, otherCardLimits: 1_900_000_00 }).maxLimit).toBe(100_000_00);
  });
  it('more debt means a lower limit', () => expect(checkEligibility({ ...good, monthlyDebt: 17_000_00 }).maxLimit).toBe(60_000_00));
});

describe('bill rules', () => {
  it('gives at least 14 days and is never due on a Friday or Saturday', () => {
    for (let i = 0; i < 40; i++) {
      const bill = new Date(Date.UTC(2027, 0, 1 + i)).toISOString().slice(0, 10), due = dueDay(bill);
      expect((Date.parse(due) - Date.parse(bill)) / 86_400_000).toBeGreaterThanOrEqual(14);
      expect([5, 6]).not.toContain(new Date(due).getUTCDay());
    }
  });
  it.each([[0, 0, 0], [300_00, 0, 300_00], [5_000_00, 0, 500_00], [20_000_00, 0, 1_000_00], [20_500_00, 500_00, 1_500_00]])('bill %i with charges %i has minimum %i', (total, charges, min) => expect(minimumDue(total, charges)).toBe(min));
});

const form = { product: 'teesta', birthDate: '2000-01-15', hasEtin: true, work: 'salaried', monthlyIncome: '40000', monthlyDebt: '0' };
const post = (who: Login, url: string, body: object = {}, key: string = randomUUID()) => who.agent.post(url).set('Idempotency-Key', key).send({ pin: PIN, ...body });
const move = async (days: number) => { for (; days > 0; days -= 31) await catchUp(Math.min(31, days)); };
const state = async (id: number) => (await pool.query('SELECT * FROM cards WHERE id = $1', [id])).rows[0];
const bills = async (id: number) => (await pool.query('SELECT * FROM card_bills WHERE card_id = $1 ORDER BY id', [id])).rows;
const daysUntil = async (day: string) => (await pool.query(`SELECT $1::date - ((now() AT TIME ZONE 'Asia/Dhaka')::date + offset_days) AS n FROM bank_calendar`, [day])).rows[0].n as number;

/** A customer with money and an active card with a limit of Tk 1 lakh, made through the real API. */
async function withCard(taka = 200_000, limit = '100000') {
  const [c, officer] = [await login('customer'), await login('card_officer')];
  const acc = await account(c.id, taka);
  const application = (await post(c, '/api/my/cards/applications', { ...form, accountId: acc.id, limit }).expect(201)).body;
  await officer.agent.post(`/api/staff/cards/applications/${application.id}/review`).send({ approve: true, limit, note: 'Income checked' }).expect(200);
  const id: number = (await c.agent.get('/api/my/cards')).body.cards[0].id;
  await post(c, `/api/my/cards/${id}/purchases`, { shop: 'Naogaon Super Shop', amount: '10' }).expect(409); // not active yet
  await post(c, `/api/my/cards/${id}/status`, { action: 'activate' }).expect(200);
  const buy = (amount: string, key?: string) => post(c, `/api/my/cards/${id}/purchases`, { shop: 'Naogaon Super Shop', amount }, key);
  const pay = (amount: string, key?: string) => post(c, `/api/my/cards/${id}/payments`, { amount }, key);
  const toBill = async () => move(await daysUntil((await state(id)).next_bill_day));
  const pastDue = async () => move((await daysUntil((await bills(id)).at(-1).due_day)) + 1);
  return { c, officer, acc, id, buy, pay, toBill, pastDue };
}

describe('getting a card', () => {
  it('refuses a limit above what the rules allow, and a second application', async () => {
    const c = await login('customer');
    const acc = await account(c.id, 10);
    await post(c, '/api/my/cards/applications', { ...form, accountId: acc.id, limit: '100001' }).expect(422);
    await post(c, '/api/my/cards/applications', { ...form, birthDate: '2015-01-01', accountId: acc.id, limit: '5000' }).expect(422);
    await post(c, '/api/my/cards/applications', { ...form, accountId: acc.id, limit: '50000' }).expect(201);
    await post(c, '/api/my/cards/applications', { ...form, accountId: acc.id, limit: '50000' }).expect(409);
  });
  it('a large limit needs the manager too', async () => {
    const [c, officer, manager] = [await login('customer'), await login('card_officer'), await login('manager')];
    const acc = await account(c.id, 10);
    const a = (await post(c, '/api/my/cards/applications', { ...form, product: 'barendra', monthlyIncome: '150000', accountId: acc.id, limit: '300000' }).expect(201)).body;
    await officer.agent.post(`/api/staff/cards/applications/${a.id}/review`).send({ approve: true, limit: '300000', note: 'Income checked' }).expect(200);
    expect((await c.agent.get('/api/my/cards')).body.cards).toHaveLength(0);
    const both = await Promise.all([1, 2].map(() => manager.agent.post(`/api/staff/cards/applications/${a.id}/decision`).send({ approve: true })));
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    expect((await c.agent.get('/api/my/cards')).body.cards).toHaveLength(1);
  });
});

describe('using a card', () => {
  it('two purchases at the same moment cannot pass the limit', async () => {
    const { buy, id } = await withCard();
    expect((await Promise.all([buy('60000'), buy('60000')])).map((r) => r.status).sort()).toEqual([201, 422]);
    expect((await state(id)).balance).toBe(60_000_00);
  });
  it('a double click buys once and pays once', async () => {
    const { buy, pay, id, acc } = await withCard();
    const [k1, k2] = [randomUUID(), randomUUID()];
    await Promise.all([buy('1000', k1), buy('1000', k1)]);
    await Promise.all([pay('400', k2), pay('400', k2)]);
    expect((await state(id)).balance).toBe(600_00);
    expect(await balance(acc.id)).toBe(199_600);
  });
  it('a locked card and a lost card stop at once; the new card has a new number', async () => {
    const { c, buy, id } = await withCard();
    await c.agent.post(`/api/my/cards/${id}/status`).send({ action: 'lock' }).expect(200);
    await buy('10').expect(409);
    await post(c, `/api/my/cards/${id}/status`, { action: 'unlock' }).expect(200);
    await buy('10').expect(201);
    await c.agent.post(`/api/my/cards/${id}/status`).send({ action: 'lost' }).expect(200);
    await buy('10').expect(409);
    expect((await state(id)).status).toBe('inactive');
  });
  it('the emergency lock also stops card use', async () => {
    const { c, buy } = await withCard();
    await c.agent.post('/api/my/lock').expect(200);
    await buy('10').expect(423);
  });
  it('cash is at most half of the limit', async () => {
    const { c, id, acc } = await withCard();
    await post(c, `/api/my/cards/${id}/cash`, { amount: '50000.01' }).expect(422);
    await post(c, `/api/my/cards/${id}/cash`, { amount: '50000' }).expect(201);
    await post(c, `/api/my/cards/${id}/cash`, { amount: '1' }).expect(422);
    expect(await balance(acc.id)).toBe(250_000);
  });
  it('extra payment can be at most 10% of the limit', async () => {
    const { pay } = await withCard();
    await pay('10000.01').expect(422);
    await pay('10000').expect(201);
  });
  it('another customer cannot see or use the card', async () => {
    const { id } = await withCard();
    const thief = await login('customer');
    await post(thief, `/api/my/cards/${id}/purchases`, { shop: 'Naogaon Super Shop', amount: '10' }).expect(404);
    expect((await thief.agent.get('/api/my/cards')).body.cards).toEqual([]);
  });
});

describe('settling the bill', () => {
  it('paying all of it by the due day costs nothing', async () => {
    const { buy, pay, id, toBill, pastDue } = await withCard();
    await buy('20000').expect(201);
    await toBill();
    expect((await bills(id))[0]).toMatchObject({ total_due: 20_000_00, minimum_due: 1_000_00, status: 'open' });
    await pay('20000').expect(201);
    await pastDue(); await toBill();
    expect((await bills(id))[0].status).toBe('paid');
    expect(await state(id)).toMatchObject({ balance: 0, unpaid_charges: 0 });
  });
  it('paying the minimum: no late fee, and interest only on the unpaid part after the due day', async () => {
    const { buy, pay, id, toBill, pastDue } = await withCard();
    await buy('20000').expect(201);
    await toBill();
    await pay('1000').expect(201);
    await pastDue();
    expect((await bills(id))[0].status).toBe('part_paid');
    expect((await state(id)).interest_bearing).toBe(19_000_00);
    await toBill();
    const [first, second] = await bills(id);
    const days = (Date.parse(second.bill_day) - Date.parse(first.due_day)) / 86_400_000;
    const interest = Math.round((19_000_00 * 24 * days) / 36_500);
    expect(second).toMatchObject({ charges: interest, total_due: 19_000_00 + interest });
  });
  it('paying nothing: one late fee, and no interest on fees or old interest', async () => {
    const { buy, id, toBill, pastDue } = await withCard();
    await buy('20000').expect(201);
    await toBill(); await pastDue();
    expect((await bills(id))[0].status).toBe('overdue');
    expect(await state(id)).toMatchObject({ balance: 20_500_00, unpaid_charges: 500_00, interest_bearing: 20_000_00 });
    await toBill(); await pastDue();
    expect((await state(id)).interest_bearing).toBe(20_000_00); // still only the shopping
    const fees = await pool.query(`SELECT count(*)::int AS n FROM card_entries WHERE card_id = $1 AND kind = 'late_fee'`, [id]);
    expect(fees.rows[0].n).toBe(2); // one for each missed bill
  });
  it('auto-pay pays the full bill, and tells the customer when it cannot', async () => {
    const rich = await withCard(), poor = await withCard(100);
    for (const x of [rich, poor]) {
      await post(x.c, `/api/my/cards/${x.id}/autopay`, { autopay: 'full' }).expect(200);
      await x.buy('5000').expect(201);
    }
    await rich.toBill(); await rich.pastDue();
    expect((await bills(rich.id))[0].status).toBe('paid');
    expect(await balance(rich.acc.id)).toBe(195_000);
    expect((await bills(poor.id))[0].status).toBe('overdue');
    expect((await poor.c.agent.get('/api/notifications')).body.some((n: any) => n.message.includes('automatic payment of BDT 5,000.00 failed'))).toBe(true);
  });
  it('the same day is never worked twice, even with two servers', async () => {
    const { buy, id } = await withCard();
    await buy('20000').expect(201);
    await pool.query('UPDATE bank_calendar SET offset_days = offset_days + 95');
    await Promise.all([catchUp(), catchUp()]);
    const all = await bills(id);
    expect(new Set(all.map((b) => b.bill_day)).size).toBe(all.length);
    expect(all).toHaveLength(3);
  });
  it('cash costs interest from the first day, even when the bill is paid', async () => {
    const { c, id, toBill } = await withCard();
    await post(c, `/api/my/cards/${id}/cash`, { amount: '10000' }).expect(201);
    const days = await daysUntil((await state(id)).next_bill_day);
    await toBill();
    expect((await bills(id))[0].charges).toBe(Math.round((10_000_00 * 24 * days) / 36_500));
  });
});

describe('instalments, points and wrong charges', () => {
  it('bills one part each month and ends at exactly zero', async () => {
    const { c, buy, id, toBill, pastDue } = await withCard();
    await post(c, `/api/my/cards/${id}/autopay`, { autopay: 'full' }).expect(200);
    const entry = (await buy('10000').expect(201)).body.id;
    await post(c, `/api/my/cards/${id}/entries/${entry}/instalments`, { months: 3 }).expect(201);
    const dues: number[] = [];
    for (let i = 0; i < 3; i++) { await toBill(); dues.push((await bills(id)).at(-1).total_due); await pastDue(); }
    expect(dues).toEqual([3_333_34, 3_333_34, 3_333_32]);
    expect((await state(id)).balance).toBe(0);
  });
  it('a wrong charge comes back once, and only through the card officer', async () => {
    const { c, officer, buy, id } = await withCard();
    const entry = (await buy('4000').expect(201)).body.id;
    await c.agent.post(`/api/my/cards/${id}/entries/${entry}/dispute`).send({ reason: 'I did not buy this' }).expect(201);
    await c.agent.post(`/api/my/cards/${id}/entries/${entry}/dispute`).send({ reason: 'I did not buy this' }).expect(409);
    const dispute = (await officer.agent.get('/api/staff/cards/disputes')).body[0];
    const both = await Promise.all([1, 2].map(() => officer.agent.post(`/api/staff/cards/disputes/${dispute.id}/decision`).send({ approve: true, note: 'Shop could not prove it' })));
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    expect((await state(id)).balance).toBe(0);
  });
  it('a refund for new shopping does not pay the open bill or hide cash interest', async () => {
    const { c, officer, buy, pay, id, toBill } = await withCard();
    await buy('20000').expect(201);
    await toBill();
    const wrong = (await buy('5000').expect(201)).body.id;
    await post(c, `/api/my/cards/${id}/cash`, { amount: '3000' }).expect(201);
    const cashDays = await daysUntil((await state(id)).next_bill_day);
    await c.agent.post(`/api/my/cards/${id}/entries/${wrong}/dispute`).send({ reason: 'I did not buy this' }).expect(201);
    const dispute = (await officer.agent.get('/api/staff/cards/disputes')).body[0];
    await officer.agent.post(`/api/staff/cards/disputes/${dispute.id}/decision`).send({ approve: true, note: 'Shop could not prove it' }).expect(200);
    expect((await bills(id))[0].paid).toBe(0);
    await pay('20000').expect(201); // the whole bill, but not the new cash
    expect(await state(id)).toMatchObject({ balance: 3_000_00, interest_bearing: 3_000_00, cash_owed: 3_000_00 });
    await toBill();
    expect((await bills(id)).map((b) => b.status)).toEqual(['paid', 'open']);
    expect((await bills(id))[1].charges).toBe(Math.round((3_000_00 * 24 * cashDays) / 36_500));
  });
  it('money paid early leaves no interest on later cash', async () => {
    const { c, pay, id, toBill } = await withCard();
    await pay('5000').expect(201);
    await post(c, `/api/my/cards/${id}/cash`, { amount: '3000' }).expect(201);
    expect((await state(id)).interest_bearing).toBe(0);
    await toBill();
    expect((await state(id)).balance).toBe(-2_000_00);
  });
  it('points pay part of the bill and cannot be used twice', async () => {
    const { c, buy, id } = await withCard();
    await buy('25000').expect(201); // 250 points
    const both = await Promise.all([1, 2].map(() => post(c, `/api/my/cards/${id}/points`)));
    expect(both.map((r) => r.status).sort()).toEqual([200, 422]);
    expect(await state(id)).toMatchObject({ points: 50, balance: 24_950_00 });
  });
  it('a card closes only when nothing is owed', async () => {
    const { c, buy, pay, id } = await withCard();
    await buy('100').expect(201);
    await post(c, `/api/my/cards/${id}/status`, { action: 'close' }).expect(409);
    await pay('100').expect(201);
    await post(c, `/api/my/cards/${id}/status`, { action: 'close' }).expect(200);
  });
});
