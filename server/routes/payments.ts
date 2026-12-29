import { Router } from 'express';
import { z } from 'zod';
import { config, rules } from '../config';
import { pool } from '../db';
import { conflict, forbidden, notFound } from '../errors';
import { allow, currentUser, idempotencyKey } from '../middleware';
import { today } from '../services/calendar';
import { changeDebitCard, issueDebitCard, requestDebitCard, useDebitCard } from '../services/debit-cards';
import { billers, decidePayment, feeFor, otherBanks, pay, sampleQrs, type PaymentInput } from '../services/payments';
import { readQr } from '../services/qr';
import { audit, reference } from '../services/records';
import { closePlan, openPlan, quote } from '../services/savings';
import { addSchedule } from '../services/schedules';
import { checkPin } from '../services/security';
import * as v from '../validation';

export const payments = Router();
payments.use(allow('own:bank'));

// ---- What a payment must look like ----
const phone = z.string().regex(/^01[3-9]\d{8}$/, 'Enter a mobile number such as 01712345678.');
const base = { accountId: v.id, amount: v.amount, note: v.note };
const payee = z.discriminatedUnion('kind', [
  z.object({ ...base, kind: z.literal('bill'), name: z.enum(billers), number: z.string().regex(/^[0-9-]{5,20}$/, 'Enter the customer number from your bill.') }),
  z.object({ ...base, kind: z.literal('recharge'), name: z.enum(['Prepaid', 'Postpaid']), number: phone }),
  z.object({ ...base, kind: z.literal('wallet'), name: z.literal('Mobile wallet').default('Mobile wallet'), number: phone }),
  z.object({ ...base, kind: z.literal('bank'), name: z.enum(otherBanks), network: z.enum(['npsb', 'beftn', 'rtgs']), number: z.string().regex(/^\d{8,17}$/, 'An account number at another bank has 8 to 17 digits.') }),
]);
const pinOf = (body: unknown) => z.object({ pin: v.pin }).parse(body).pin;

payments.get('/payments', async (req, res) => {
  const [list, schedules] = await Promise.all([
    pool.query('SELECT id, kind, network, name, number, amount, fee, status, risk_reasons, decision_note, ready_day, created_at FROM payments WHERE user_id = $1 ORDER BY id DESC LIMIT 40', [currentUser(req).id]),
    pool.query(`SELECT id, kind, details, amount, repeat, next_day, status, last_result FROM schedules WHERE user_id = $1 ORDER BY status = 'active' DESC, next_day, id LIMIT 40`, [currentUser(req).id]),
  ]);
  res.json({
    payments: list.rows.map((p) => ({ ...p, reference: reference('PAY', p.id) })),
    schedules: schedules.rows.map(({ details, ...s }) => ({ ...s, reference: reference('SCH', s.id), to: details.name ?? details.toAccountNumber })),
    billers, banks: otherBanks, qrs: sampleQrs, today: await today(pool), fees: { npsb: feeFor({ kind: 'bank', network: 'npsb' }), rtgs: feeFor({ kind: 'bank', network: 'rtgs' }) }, rtgsMin: rules.rtgsMin,
  });
});
payments.post('/payments', async (req, res) => {
  const body = payee.parse(req.body);
  const key = idempotencyKey(req);
  await checkPin(currentUser(req).id, pinOf(req.body));
  const done = await pay(currentUser(req), body as PaymentInput, key);
  res.status(201).json({ status: done.status, reference: reference('PAY', done.id) });
});
payments.post('/qr/read', (req, res) => { res.json(readQr(z.object({ code: z.string().max(512) }).parse(req.body).code)); });
payments.post('/qr/pay', async (req, res) => {
  const body = z.object({ code: z.string().max(512), accountId: v.id, amount: v.amount }).parse(req.body);
  // The shop and a fixed amount come from the checked code, never from the screen.
  const shop = readQr(body.code);
  if (shop.amount && v.amount.parse(shop.amount) !== body.amount) throw conflict('The amount is not the same as in the QR code.');
  const key = idempotencyKey(req);
  await checkPin(currentUser(req).id, pinOf(req.body));
  const done = await pay(currentUser(req), { accountId: body.accountId, kind: 'qr', name: shop.name, number: shop.id, amount: body.amount, note: '' }, key);
  res.status(201).json({ status: done.status, reference: reference('PAY', done.id) });
});

// ---- Payments on a date ----
payments.post('/schedules', async (req, res) => {
  const user = currentUser(req);
  const when = z.object({ repeat: z.enum(['once', 'week', 'month']), firstDay: z.iso.date() }).parse(req.body);
  const isTransfer = req.body?.kind === 'transfer';
  const details = isTransfer ? z.object({ accountId: v.id, toAccountNumber: v.accountNumber, amount: v.amount, note: v.note }).parse(req.body) : payee.parse(req.body);
  await checkPin(user.id, pinOf(req.body));
  if (!(await pool.query('SELECT 1 FROM accounts WHERE id = $1 AND user_id = $2', [details.accountId, user.id])).rowCount) throw notFound('Account');
  if ('toAccountNumber' in details) {
    const { accountId, ...rest } = details;
    if (!(await pool.query(`SELECT 1 FROM accounts WHERE account_number = $1 AND status = 'active'`, [rest.toAccountNumber])).rowCount) throw notFound('Recipient account');
    return void res.status(201).json(await addSchedule(pool, user.id, 'transfer', { fromAccountId: accountId, ...rest }, when.repeat, when.firstDay));
  }
  res.status(201).json(await addSchedule(pool, user.id, details.kind, details as PaymentInput, when.repeat, when.firstDay));
});
payments.delete('/schedules/:id', async (req, res) => {
  const id = v.id.parse(req.params.id);
  const done = await pool.query(`UPDATE schedules SET status = 'stopped' WHERE id = $1 AND user_id = $2 AND status = 'active' RETURNING id`, [id, currentUser(req).id]);
  if (!done.rowCount) throw notFound('Scheduled payment');
  await audit(pool, currentUser(req).id, 'schedule.stopped', reference('SCH', id));
  res.json({ ok: true });
});

// ---- Savings plans ----
const plan = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('dps'), amount: v.amount, months: z.union([12, 24, 36, 60, 120].map((n) => z.literal(n)) as any) as z.ZodType<number> }),
  z.object({ kind: z.literal('fdr'), amount: v.amount, months: z.number().refine((n) => n in rules.fdrRates, 'Choose one of the listed times.') }),
]);
payments.get('/savings', async (req, res) => {
  const user = currentUser(req);
  const [plans, accounts, me] = await Promise.all([
    pool.query(`SELECT id, kind, amount, months, annual_rate, held, months_paid, next_day, auto_renew, status, interest_paid, tax_cut, start_day FROM savings_plans WHERE user_id = $1 ORDER BY status = 'active' DESC, id DESC`, [user.id]),
    pool.query(`SELECT coalesce(sum(floor(accrued_interest)), 0)::bigint AS earned FROM accounts WHERE user_id = $1 AND type = 'savings'`, [user.id]),
    pool.query('SELECT tax_return_number IS NOT NULL AS proof FROM users WHERE id = $1', [user.id]),
  ]);
  res.json({
    plans: await Promise.all(plans.rows.map(async (p) => ({ ...p, reference: reference('PLN', p.id), atEnd: p.status === 'active' ? (await quote(pool, user.id, p.kind, p.amount, p.months)).atEnd : null }))),
    earned: accounts.rows[0].earned, taxProof: me.rows[0].proof, rates: { savings: rules.savingsRate, dps: rules.dpsRate, fdr: rules.fdrRates, early: rules.earlyRate, tax: me.rows[0].proof ? rules.taxWithProof : rules.taxWithoutProof },
  });
});
payments.post('/savings/quote', async (req, res) => { const body = plan.parse(req.body); res.json(await quote(pool, currentUser(req).id, body.kind, body.amount, body.months)); });
payments.post('/savings', async (req, res) => {
  const body = plan.parse(req.body);
  const more = z.object({ accountId: v.id, autoRenew: z.boolean().default(false) }).parse(req.body);
  const key = idempotencyKey(req);
  await checkPin(currentUser(req).id, pinOf(req.body));
  res.status(201).json(await openPlan(currentUser(req), { ...body, ...more }, key));
});
payments.post('/savings/:id/close', async (req, res) => {
  await checkPin(currentUser(req).id, pinOf(req.body));
  await closePlan(currentUser(req), v.id.parse(req.params.id));
  res.json({ ok: true });
});
payments.post('/tax-return', async (req, res) => {
  const { number } = z.object({ number: z.string().trim().regex(/^[0-9A-Za-z-]{6,30}$/, 'Enter the number from your tax return receipt.') }).parse(req.body);
  await pool.query('UPDATE users SET tax_return_number = $2 WHERE id = $1', [currentUser(req).id, number]);
  await audit(pool, currentUser(req).id, 'tax_return.added');
  res.json({ ok: true });
});

// ---- Debit cards ----
const cashMachine = 'Cash machine', demoShops = { atm: cashMachine, shop: 'Bogura Doi Ghar', online: 'Dinajpur Rice Online' } as const;
payments.get('/debit-cards', async (req, res) => {
  const cards = await pool.query(`SELECT d.id, d.account_id, d.last4, d.status, d.atm_on, d.shop_on, d.online_on, a.account_number, a.balance FROM debit_cards d JOIN accounts a ON a.id = d.account_id WHERE d.user_id = $1 AND d.status <> 'closed' ORDER BY d.id DESC`, [currentUser(req).id]);
  res.json({ cards: cards.rows, demo: config.demoMode, limits: { atm: rules.debitAtmDaily, shop: rules.debitShopDaily } });
});
payments.post('/debit-cards', async (req, res) => {
  const { accountId } = z.object({ accountId: v.id }).parse(req.body);
  await checkPin(currentUser(req).id, pinOf(req.body));
  res.status(201).json(await requestDebitCard(currentUser(req), accountId));
});
payments.post('/debit-cards/:id/status', async (req, res) => {
  const { action } = z.object({ action: z.enum(['activate', 'lock', 'unlock', 'lost']) }).parse(req.body);
  if (action === 'activate' || action === 'unlock') await checkPin(currentUser(req).id, pinOf(req.body));
  await changeDebitCard(currentUser(req), v.id.parse(req.params.id), action);
  res.json({ ok: true });
});
payments.post('/debit-cards/:id/switch', async (req, res) => {
  const { place, on } = z.object({ place: z.enum(['atm', 'shop', 'online']), on: z.boolean() }).parse(req.body);
  if (on) await checkPin(currentUser(req).id, pinOf(req.body)); // switching off must be quick
  const done = await pool.query(`UPDATE debit_cards SET ${place}_on = $3 WHERE id = $1 AND user_id = $2 AND status <> 'closed' RETURNING id`, [v.id.parse(req.params.id), currentUser(req).id, on]);
  if (!done.rowCount) throw notFound('Card');
  res.json({ ok: true });
});
payments.post('/debit-cards/:id/use', async (req, res) => {
  if (!config.demoMode && !config.isTest) throw forbidden('Demo purchases are switched off.');
  const { place, amount } = z.object({ place: z.enum(['atm', 'shop', 'online']), amount: v.amount }).parse(req.body);
  await useDebitCard(currentUser(req), v.id.parse(req.params.id), place, demoShops[place], amount, idempotencyKey(req));
  res.status(201).json({ ok: true });
});

// ---- Staff ----
export const staffPayments = Router();
staffPayments.get('/debit-cards', allow('debit:issue'), async (_req, res) => {
  res.json((await pool.query(`SELECT d.id, d.last4, d.status, d.created_at, u.full_name AS customer, right(a.account_number, 4) AS account FROM debit_cards d JOIN users u ON u.id = d.user_id JOIN accounts a ON a.id = d.account_id
                              ORDER BY d.status = 'requested' DESC, d.id DESC LIMIT 100`)).rows);
});
staffPayments.post('/debit-cards/:id/decision', allow('debit:issue'), async (req, res) => {
  await issueDebitCard(currentUser(req), v.id.parse(req.params.id), z.object({ approve: z.boolean() }).parse(req.body).approve);
  res.json({ ok: true });
});
staffPayments.get('/risk/payments', allow('risk:handle'), async (_req, res) => {
  const rows = (await pool.query(
    `SELECT p.id, p.kind, p.network, p.name, p.number, p.amount, p.note, p.risk_reasons, p.created_at, u.full_name AS customer, a.balance FROM payments p JOIN users u ON u.id = p.user_id JOIN accounts a ON a.id = p.account_id
     WHERE p.status = 'under_review' ORDER BY p.id`)).rows;
  res.json(rows.map((p) => ({ ...p, reference: reference('PAY', p.id) })));
});
staffPayments.post('/risk/payments/:id/decision', allow('risk:handle'), async (req, res) => {
  const body = z.object({ approve: z.boolean(), note: v.reason }).parse(req.body);
  await decidePayment(currentUser(req), v.id.parse(req.params.id), body.approve, body.note);
  res.json({ ok: true });
});
