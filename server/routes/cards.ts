import { Router, type Request } from 'express';
import { z } from 'zod';
import { config } from '../config';
import { pool } from '../db';
import { forbidden } from '../errors';
import { allow, currentUser, idempotencyKey } from '../middleware';
import { catchUp, today } from '../services/calendar';
import * as service from '../services/cards';
import { cardProducts, type Product } from '../services/eligibility';
import { checkPin } from '../services/security';
import * as v from '../validation';

export const cards = Router();
cards.use(allow('own:bank'));

const form = z.object({
  product: z.enum(Object.keys(cardProducts) as [Product, ...Product[]]), birthDate: z.iso.date().refine((d) => d >= '1900-01-01', 'Enter your birth date.'), hasEtin: z.boolean(),
  work: z.enum(['salaried', 'business', 'professional']), monthlyIncome: v.takaText, monthlyDebt: v.takaText,
});
const cardId = (req: Request) => v.id.parse(req.params.id);
const withPin = async (req: Request) => checkPin(currentUser(req).id, z.object({ pin: v.pin }).parse(req.body).pin);

cards.get('/', async (req, res) => {
  const user = currentUser(req);
  const [list, bills, entries, applications, plans] = await Promise.all([
    pool.query(`SELECT id, account_id, product, last4, status, credit_limit, annual_rate, balance, interest_bearing, cash_owed, points, autopay, next_bill_day FROM cards WHERE user_id = $1 AND status <> 'closed' ORDER BY id`, [user.id]),
    pool.query('SELECT b.* FROM card_bills b JOIN cards c ON c.id = b.card_id WHERE c.user_id = $1 ORDER BY b.id DESC LIMIT 24', [user.id]),
    pool.query(`SELECT e.id, e.card_id, e.kind, e.amount, e.description, e.day, e.bill_id, d.status AS dispute, d.answer, i.months AS instalments FROM card_entries e JOIN cards c ON c.id = e.card_id
                LEFT JOIN card_disputes d ON d.entry_id = e.id LEFT JOIN card_instalments i ON i.entry_id = e.id WHERE c.user_id = $1 ORDER BY e.id DESC LIMIT 60`, [user.id]),
    pool.query('SELECT id, product, requested_limit, approved_limit, status, officer_note, created_at FROM card_applications WHERE user_id = $1 ORDER BY id DESC LIMIT 5', [user.id]),
    pool.query('SELECT i.* FROM card_instalments i JOIN cards c ON c.id = i.card_id WHERE c.user_id = $1 AND i.not_billed > 0', [user.id]),
  ]);
  res.json({ cards: list.rows, bills: bills.rows, entries: entries.rows, applications: applications.rows, plans: plans.rows, products: cardProducts, shops: service.shops, today: await today(pool), demo: config.demoMode });
});
cards.post('/eligibility', async (req, res) => { res.json(await service.eligibilityOf(pool, currentUser(req).id, form.parse(req.body))); });
cards.post('/applications', async (req, res) => {
  const body = form.extend({ accountId: v.id, limit: v.amount }).parse(req.body);
  await withPin(req);
  res.status(201).json(await service.applyForCard(currentUser(req), body));
});
cards.post('/:id/purchases', async (req, res) => {
  if (!config.demoMode && !config.isTest) throw forbidden('Demo purchases are switched off.');
  const body = z.object({ shop: z.enum(service.shops), amount: v.amount }).parse(req.body);
  res.status(201).json(await service.buy(currentUser(req), cardId(req), body.shop, body.amount, idempotencyKey(req)));
});
cards.post('/:id/cash', async (req, res) => {
  const body = z.object({ amount: v.amount }).parse(req.body);
  const key = idempotencyKey(req);
  await withPin(req);
  await service.takeCash(currentUser(req), cardId(req), body.amount, key);
  res.status(201).json({ ok: true });
});
cards.post('/:id/payments', async (req, res) => {
  const body = z.object({ amount: v.amount }).parse(req.body);
  const key = idempotencyKey(req);
  await withPin(req);
  await service.payCard(currentUser(req), cardId(req), body.amount, key);
  res.status(201).json({ ok: true });
});
cards.post('/:id/status', async (req, res) => {
  const { action } = z.object({ action: z.enum(['activate', 'lock', 'unlock', 'lost', 'close']) }).parse(req.body);
  // Locking must be fast, so it needs no PIN. Anything that opens or ends a card does.
  if (action !== 'lock' && action !== 'lost') await withPin(req);
  await service.changeCard(currentUser(req), cardId(req), action);
  res.json({ ok: true });
});
cards.post('/:id/autopay', async (req, res) => {
  const { autopay } = z.object({ autopay: z.enum(['off', 'minimum', 'full']) }).parse(req.body);
  await withPin(req);
  await pool.query(`UPDATE cards SET autopay = $3 WHERE id = $1 AND user_id = $2 AND status <> 'closed'`, [cardId(req), currentUser(req).id, autopay]);
  res.json({ ok: true });
});
cards.post('/:id/points', async (req, res) => { await service.usePoints(currentUser(req), cardId(req), idempotencyKey(req)); res.json({ ok: true }); });
cards.post('/:id/entries/:entry/instalments', async (req, res) => {
  const { months } = z.object({ months: z.union([z.literal(3), z.literal(6), z.literal(12)]) }).parse(req.body);
  await service.startInstalments(currentUser(req), cardId(req), v.id.parse(req.params.entry), months);
  res.status(201).json({ ok: true });
});
cards.post('/:id/entries/:entry/dispute', async (req, res) => {
  const { reason } = z.object({ reason: v.reason }).parse(req.body);
  await service.openDispute(currentUser(req), cardId(req), v.id.parse(req.params.entry), reason);
  res.status(201).json({ ok: true });
});

export const staffCards = Router();
staffCards.get('/', allow('card:view'), async (_req, res) => {
  res.json((await pool.query(
    `SELECT c.id, u.full_name AS customer, c.product, c.last4, c.status, c.credit_limit, c.balance, c.next_bill_day, b.status AS last_bill
     FROM cards c JOIN users u ON u.id = c.user_id LEFT JOIN LATERAL (SELECT status FROM card_bills WHERE card_id = c.id ORDER BY id DESC LIMIT 1) b ON true ORDER BY c.id DESC LIMIT 100`)).rows);
});
staffCards.get('/applications', allow('card:view'), async (_req, res) => {
  res.json((await pool.query(
    `SELECT a.id, a.user_id, a.product, a.work, a.monthly_income, a.monthly_debt, a.requested_limit, a.approved_limit, a.status, a.officer_note, a.created_at, u.full_name AS customer, date_part('year', age(a.birth_date))::int AS age,
            (SELECT coalesce(sum(e.amount) FILTER (WHERE e.amount > 0), 0)::bigint / 3 FROM ledger_entries e WHERE e.account_id = a.account_id AND e.created_at > now() - interval '3 months') AS average_monthly_income,
            NOT EXISTS (SELECT 1 FROM card_bills b JOIN cards c ON c.id = b.card_id WHERE c.user_id = a.user_id AND b.status = 'overdue') AS clean_history
     FROM card_applications a JOIN users u ON u.id = a.user_id ORDER BY a.status IN ('submitted','recommended') DESC, a.id DESC LIMIT 100`)).rows);
});
staffCards.post('/applications/:id/review', allow('card:review'), async (req, res) => {
  const body = z.object({ approve: z.boolean(), limit: v.amount, note: v.reason }).parse(req.body);
  await service.reviewCard(currentUser(req), cardId(req), body.approve, body.limit, body.note);
  res.json({ ok: true });
});
staffCards.post('/applications/:id/decision', allow('card:approve'), async (req, res) => {
  await service.decideCard(currentUser(req), cardId(req), z.object({ approve: z.boolean() }).parse(req.body).approve);
  res.json({ ok: true });
});
staffCards.get('/disputes', allow('card:review'), async (_req, res) => {
  res.json((await pool.query(
    `SELECT d.id, d.reason, d.status, d.answer, d.answer_by, e.amount, e.description AS shop, e.day, c.last4, u.full_name AS customer
     FROM card_disputes d JOIN card_entries e ON e.id = d.entry_id JOIN cards c ON c.id = e.card_id JOIN users u ON u.id = c.user_id ORDER BY d.status = 'open' DESC, d.id DESC LIMIT 100`)).rows);
});
staffCards.post('/disputes/:id/decision', allow('card:review'), async (req, res) => {
  const body = z.object({ approve: z.boolean(), note: v.reason }).parse(req.body);
  await service.decideDispute(currentUser(req), cardId(req), body.approve, body.note);
  res.json({ ok: true });
});
staffCards.get('/calendar', allow('calendar:move'), async (_req, res) => { res.json({ today: await today(pool), canMove: config.demoMode }); });
staffCards.post('/calendar', allow('calendar:move'), async (req, res) => {
  const { days } = z.object({ days: z.number().int().min(1).max(31) }).parse(req.body);
  if (!config.demoMode) throw forbidden('Only a demo bank can move its date.');
  res.json(await catchUp(days));
});
