import { Router } from 'express';
import { z } from 'zod';
import { inTransaction, pool } from '../db';
import { conflict, forbidden, notFound } from '../errors';
import { allow, currentUser, idempotencyKey } from '../middleware';
import { roles } from '../permissions';
import { closeDrawer, decideCash, handleCash } from '../services/cash';
import { checkLedger } from '../services/ledger';
import { decideLoan, reviewLoan } from '../services/loans';
import { audit, notify } from '../services/records';
import { hash } from '../services/security';
import { decideTransfer } from '../services/transfers';
import * as v from '../validation';

export const staff = Router();
const decision = z.object({ approve: z.boolean() });
const decisionWithReason = decision.extend({ note: v.reason });
const search = (value: unknown) => `%${z.string().trim().max(100).default('').parse(value).replace(/[\\%_]/g, '\\$&')}%`;

// ---- Accounts ----
staff.get('/accounts/lookup/:accountNumber', allow('account:lookup'), async (req, res) => {
  const found = (await pool.query(
    `SELECT a.id, a.account_number, a.type, a.status, a.balance, u.id AS customer_id, u.full_name, u.digital_locked FROM accounts a JOIN users u ON u.id = a.user_id WHERE a.account_number = $1`,
    [v.accountNumber.parse(req.params.accountNumber)])).rows[0];
  if (!found) throw notFound('Account');
  await audit(pool, currentUser(req).id, 'account.viewed', found.account_number); // staff who look at a balance leave a trace
  res.json(found);
});
staff.get('/accounts', allow('account:list'), async (req, res) => {
  const status = z.enum(['pending', 'active', 'frozen', 'closed']).optional().parse(req.query.status);
  res.json((await pool.query(
    `SELECT a.id, a.account_number, a.type, a.status, a.balance, a.created_at, u.full_name, u.email, b.name AS branch, coalesce(k.status, 'missing') AS papers FROM accounts a JOIN users u ON u.id = a.user_id JOIN branches b ON b.id = a.branch_id LEFT JOIN kyc k ON k.user_id = u.id
     WHERE ($4::int IS NULL OR a.branch_id = $4) AND ($1::text IS NULL OR a.status = $1) AND (u.full_name ILIKE $2 OR a.account_number LIKE $2) ORDER BY a.id DESC LIMIT 50 OFFSET $3`,
    [status ?? null, search(req.query.search), (v.page.parse(req.query.page) - 1) * 50, currentUser(req).branch_id])).rows);
});
const allowedChanges: Record<string, string[]> = { pending: ['active', 'closed'], active: ['frozen', 'closed'], frozen: ['active'], closed: [] };
staff.post('/accounts/:id/status', allow('account:manage'), async (req, res) => {
  const manager = currentUser(req);
  const { status, reason } = z.object({ status: z.enum(['active', 'frozen', 'closed']), reason: v.reason }).parse(req.body);
  await inTransaction(async (db) => {
    const account = (await db.query(`SELECT * FROM accounts WHERE id = $1 AND type <> 'internal' AND ($2::int IS NULL OR branch_id = $2) FOR UPDATE`, [v.id.parse(req.params.id), manager.branch_id])).rows[0];
    if (!account) throw notFound('Account');
    if (!allowedChanges[account.status].includes(status)) throw conflict(`An account that is ${account.status} cannot become ${status}.`);
    if (account.status === 'pending' && status === 'active' && !(await db.query(`SELECT 1 FROM kyc WHERE user_id = $1 AND status = 'approved'`, [account.user_id])).rowCount) throw conflict('Check the customer’s papers first.');
    if (status === 'closed' && account.balance > 0) throw conflict('Empty the account before closing it.');
    if (status === 'closed' && (await db.query(`SELECT 1 FROM loans WHERE account_id = $1 AND status IN ('submitted','recommended','active')`, [account.id])).rowCount) throw conflict('This account has an open loan.');
    if (status === 'closed' && (await db.query(`SELECT 1 FROM savings_plans WHERE account_id = $1 AND status = 'active'`, [account.id])).rowCount) throw conflict('This account has an open savings plan.');
    await db.query('UPDATE accounts SET status = $2 WHERE id = $1', [account.id, status]);
    await notify(db, account.user_id, `Your account ending ${account.account_number.slice(-4)} is now ${status}. Reason: ${reason}`);
    await audit(db, manager.id, `account.${status}`, account.account_number, { from: account.status, reason });
  });
  res.json({ ok: true });
});

// ---- Teller: cash drawer ----
staff.get('/drawer', allow('cash:handle'), async (req, res) => {
  const drawer = (await pool.query('SELECT id, opening_cash, expected, opened_at FROM cash_drawers WHERE teller_id = $1 AND closed_at IS NULL', [currentUser(req).id])).rows[0] ?? null;
  const requests = drawer ? (await pool.query(
    'SELECT r.id, r.kind, r.amount, r.status, r.created_at, a.account_number FROM cash_requests r JOIN accounts a ON a.id = r.account_id WHERE r.drawer_id = $1 ORDER BY r.id DESC', [drawer.id])).rows : [];
  res.json({ drawer, requests });
});
staff.post('/drawer/open', allow('cash:handle'), async (req, res) => {
  const { openingCash } = z.object({ openingCash: v.takaText }).parse(req.body);
  const saved = await pool.query('INSERT INTO cash_drawers (teller_id, opening_cash, expected) VALUES ($1, $2, $2) ON CONFLICT DO NOTHING RETURNING id, expected', [currentUser(req).id, openingCash]);
  if (!saved.rowCount) throw conflict('Your drawer is already open.');
  await audit(pool, currentUser(req).id, 'drawer.opened', `drawer ${saved.rows[0].id}`, { openingCash });
  res.status(201).json(saved.rows[0]);
});
staff.post('/drawer/close', allow('cash:handle'), async (req, res) => {
  const { countedCash } = z.object({ countedCash: v.takaText }).parse(req.body);
  res.json(await closeDrawer(currentUser(req), countedCash));
});
staff.post('/cash', allow('cash:handle'), async (req, res) => {
  const body = z.object({ kind: z.enum(['deposit', 'withdrawal']), accountNumber: v.accountNumber, amount: v.amount, note: v.note }).parse(req.body);
  res.status(201).json(await handleCash(currentUser(req), body, idempotencyKey(req)));
});

// ---- Manager ----
staff.get('/cash/pending', allow('cash:approve'), async (req, res) => {
  res.json((await pool.query(
    `SELECT r.id, r.kind, r.amount, r.note, r.created_at, a.account_number, u.full_name AS teller FROM cash_requests r
     JOIN accounts a ON a.id = r.account_id JOIN users u ON u.id = r.requested_by WHERE r.status = 'pending' AND ($1::int IS NULL OR u.branch_id IS NULL OR u.branch_id = $1) ORDER BY r.id`, [currentUser(req).branch_id])).rows);
});
staff.post('/cash/:id/decision', allow('cash:approve'), async (req, res) => {
  await decideCash(currentUser(req), v.id.parse(req.params.id), decision.parse(req.body).approve);
  res.json({ ok: true });
});
staff.get('/drawers', allow('cash:approve'), async (req, res) => {
  res.json((await pool.query(
    `SELECT d.id, u.full_name AS teller, d.opening_cash, d.expected, d.counted, d.counted - d.expected AS difference, d.opened_at, d.closed_at, d.review_note
     FROM cash_drawers d JOIN users u ON u.id = d.teller_id WHERE $1::int IS NULL OR u.branch_id IS NULL OR u.branch_id = $1 ORDER BY (d.counted <> d.expected AND d.reviewed_by IS NULL) DESC NULLS LAST, d.id DESC LIMIT 50`, [currentUser(req).branch_id])).rows);
});
staff.post('/drawers/:id/review', allow('cash:approve'), async (req, res) => {
  const { note } = z.object({ note: v.reason }).parse(req.body);
  const id = v.id.parse(req.params.id);
  const saved = await pool.query('UPDATE cash_drawers SET reviewed_by = $2, review_note = $3 WHERE id = $1 AND closed_at IS NOT NULL AND reviewed_by IS NULL AND ($4::int IS NULL OR EXISTS (SELECT 1 FROM users u WHERE u.id = teller_id AND (u.branch_id IS NULL OR u.branch_id = $4)))', [id, currentUser(req).id, note, currentUser(req).branch_id]);
  if (!saved.rowCount) throw conflict('This drawer is not waiting for a review.');
  await audit(pool, currentUser(req).id, 'drawer.reviewed', `drawer ${id}`, { note });
  res.json({ ok: true });
});
staff.get('/reports/summary', allow('report:view'), async (req, res) => {
  const [accounts, daily, loans, waiting, branches, savings] = await Promise.all([
    pool.query(`SELECT status, count(*)::int AS count, sum(balance)::bigint AS balance FROM accounts WHERE type <> 'internal' GROUP BY status`),
    pool.query(`SELECT to_char(created_at AT TIME ZONE 'Asia/Dhaka', 'YYYY-MM-DD') AS day, kind, count(*)::int AS count, sum(amount)::bigint AS amount
                FROM transactions WHERE created_at > now() - interval '14 days' GROUP BY 1, 2 ORDER BY 1`),
    pool.query(`SELECT status, count(*)::int AS count, coalesce(sum(outstanding) FILTER (WHERE status = 'active'), 0)::bigint AS outstanding FROM loans GROUP BY status`),
    pool.query(`SELECT (SELECT count(*)::int FROM accounts WHERE status = 'pending' AND ($1::int IS NULL OR branch_id = $1)) AS accounts,
                (SELECT count(*)::int FROM cash_requests r JOIN users u ON u.id = r.requested_by WHERE r.status = 'pending' AND ($1::int IS NULL OR u.branch_id IS NULL OR u.branch_id = $1)) AS cash,
                (SELECT count(*)::int FROM loans WHERE status = 'recommended') AS loans, (SELECT count(*)::int FROM card_applications WHERE status = 'recommended') AS cards, (SELECT count(*)::int FROM transfers WHERE status = 'under_review') AS transfers,
                (SELECT count(*)::int FROM complaints WHERE status <> 'resolved' AND due_at < now()) AS late_complaints,
                (SELECT count(*)::int FROM cash_drawers d JOIN users u ON u.id = d.teller_id WHERE counted <> expected AND reviewed_by IS NULL AND ($1::int IS NULL OR u.branch_id IS NULL OR u.branch_id = $1)) AS drawer_differences, (SELECT count(*)::int FROM kyc k WHERE k.status = 'submitted' AND ($1::int IS NULL OR NOT EXISTS (SELECT 1 FROM accounts a WHERE a.user_id = k.user_id) OR EXISTS (SELECT 1 FROM accounts a WHERE a.user_id = k.user_id AND a.branch_id = $1))) AS papers`, [currentUser(req).branch_id]),
    pool.query(`SELECT b.id, b.name, count(a.id)::int AS count, coalesce(sum(a.balance), 0)::bigint AS balance FROM branches b LEFT JOIN accounts a ON a.branch_id = b.id AND a.type <> 'internal' AND a.status <> 'closed' GROUP BY b.id ORDER BY b.id`),
    pool.query(`SELECT kind, count(*)::int AS count, sum(held)::bigint AS balance FROM savings_plans WHERE status = 'active' GROUP BY kind ORDER BY kind`),
  ]);
  res.json({ accounts: accounts.rows, daily: daily.rows, loans: loans.rows, waiting: waiting.rows[0], branches: branches.rows, savings: savings.rows });
});

// ---- Loans ----
staff.get('/loans', allow('loan:view'), async (_req, res) => {
  res.json((await pool.query(
    `SELECT l.id, l.user_id, l.principal, l.months, l.annual_rate, l.total_payable, l.outstanding, l.purpose, l.status, l.officer_note, l.created_at, u.full_name AS customer,
            (SELECT coalesce(sum(e.amount) FILTER (WHERE e.amount > 0), 0)::bigint / 3 FROM ledger_entries e WHERE e.account_id = l.account_id AND e.created_at > now() - interval '3 months') AS average_monthly_income
     FROM loans l JOIN users u ON u.id = l.user_id ORDER BY l.id DESC LIMIT 100`)).rows);
});
staff.post('/loans/:id/review', allow('loan:review'), async (req, res) => {
  const body = decisionWithReason.parse(req.body);
  await reviewLoan(currentUser(req), v.id.parse(req.params.id), body.approve, body.note);
  res.json({ ok: true });
});
staff.post('/loans/:id/decision', allow('loan:approve'), async (req, res) => {
  await decideLoan(currentUser(req), v.id.parse(req.params.id), decision.parse(req.body).approve);
  res.json({ ok: true });
});

// ---- Risk officer ----
staff.get('/risk/transfers', allow('risk:handle'), async (_req, res) => {
  res.json((await pool.query(
    `SELECT t.id, t.amount, t.note, t.risk_reasons, t.created_at, a.account_number AS from_account, u.full_name AS customer, b.account_number AS to_account
     FROM transfers t JOIN accounts a ON a.id = t.from_account_id JOIN accounts b ON b.id = t.to_account_id JOIN users u ON u.id = t.requested_by
     WHERE t.status = 'under_review' ORDER BY t.id`)).rows);
});
staff.post('/risk/transfers/:id/decision', allow('risk:handle'), async (req, res) => {
  const body = decisionWithReason.parse(req.body);
  await decideTransfer(currentUser(req), v.id.parse(req.params.id), body.approve, body.note);
  res.json({ ok: true });
});
staff.get('/risk/locked-customers', allow('risk:handle'), async (_req, res) => {
  res.json((await pool.query('SELECT id, full_name, email FROM users WHERE digital_locked ORDER BY id')).rows);
});
staff.post('/risk/customers/:id/unlock', allow('risk:handle'), async (req, res) => {
  const { note } = z.object({ note: v.reason }).parse(req.body);
  const id = v.id.parse(req.params.id);
  if (!(await pool.query('UPDATE users SET digital_locked = false WHERE id = $1 AND digital_locked', [id])).rowCount) throw conflict('This customer is not locked.');
  await audit(pool, currentUser(req).id, 'customer.unlocked', `user ${id}`, { note });
  await notify(pool, id, 'Your digital banking is unlocked.');
  res.json({ ok: true });
});
staff.get('/risk/failed-logins', allow('risk:handle'), async (_req, res) => {
  res.json((await pool.query(
    `SELECT email, count(*)::int AS failures, count(DISTINCT ip)::int AS addresses, max(created_at) AS last_try FROM login_events
     WHERE NOT success AND created_at > now() - interval '24 hours' GROUP BY email ORDER BY failures DESC LIMIT 50`)).rows);
});
staff.post('/risk/services/:name', allow('risk:handle'), async (req, res) => {
  const body = z.object({ isActive: z.boolean(), message: z.string().trim().max(200).default('') }).parse(req.body);
  const saved = await pool.query('UPDATE services SET is_active = $2, message = $3, updated_at = now() WHERE name = $1', [req.params.name, body.isActive, body.message]);
  if (!saved.rowCount) throw notFound('Service');
  await audit(pool, currentUser(req).id, body.isActive ? 'service.resumed' : 'service.paused', String(req.params.name), { message: body.message });
  res.json({ ok: true });
});

// ---- Support ----
staff.get('/customers', allow('customer:contact'), async (req, res) => {
  res.json((await pool.query(`SELECT id, full_name, email, digital_locked FROM users WHERE role = 'customer' AND (full_name ILIKE $1 OR email ILIKE $1) ORDER BY id LIMIT 50`, [search(req.query.search)])).rows);
});

// ---- Auditor ----
staff.get('/audit', allow('audit:view'), async (req, res) => {
  res.json((await pool.query(
    `SELECT l.id, l.action, l.target, l.details, l.created_at, u.full_name AS actor, u.role FROM audit_log l LEFT JOIN users u ON u.id = l.actor_id
     WHERE l.action ILIKE $1 ORDER BY l.id DESC LIMIT 50 OFFSET $2`, [search(req.query.action), (v.page.parse(req.query.page) - 1) * 50])).rows);
});
staff.get('/ledger/check', allow('ledger:check'), async (_req, res) => res.json(await checkLedger(pool)));

// ---- Admin: staff logins only ----
const staffRole = z.enum(roles).exclude(['customer']);
staff.get('/users', allow('user:manage'), async (_req, res) => {
  res.json((await pool.query(`SELECT u.id, u.full_name, u.email, u.role, u.is_active, u.is_demo, u.created_at, b.name AS branch FROM users u LEFT JOIN branches b ON b.id = u.branch_id WHERE u.role <> 'system' ORDER BY u.role, u.id LIMIT 500`)).rows);
});
staff.post('/users', allow('user:manage'), async (req, res) => {
  const body = z.object({ fullName: v.fullName, email: v.email, password: v.newPassword, role: staffRole, branchId: v.id.nullable().default(null) }).parse(req.body);
  const saved = await pool.query('INSERT INTO users (full_name, email, password_hash, role, branch_id) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (email) DO NOTHING RETURNING id, full_name, email, role',
    [body.fullName, body.email, await hash(body.password), body.role, body.branchId]);
  if (!saved.rowCount) throw conflict('This email already has a login.');
  await audit(pool, currentUser(req).id, 'user.created', body.email, { role: body.role });
  res.status(201).json(saved.rows[0]);
});
staff.patch('/users/:id', allow('user:manage'), async (req, res) => {
  const admin = currentUser(req);
  const id = v.id.parse(req.params.id);
  const body = z.object({ isActive: z.boolean().optional(), role: staffRole.optional() }).parse(req.body);
  if (id === admin.id) throw forbidden('You cannot change your own login.');
  const target = (await pool.query('SELECT role, is_demo FROM users WHERE id = $1', [id])).rows[0];
  if (!target) throw notFound('User');
  if (target.is_demo) throw forbidden('Demo logins cannot be changed.');
  if (body.role && target.role === 'customer') throw conflict('A customer cannot become staff. Create a new staff login.');
  await pool.query('UPDATE users SET is_active = coalesce($2, is_active), role = coalesce($3, role) WHERE id = $1', [id, body.isActive ?? null, body.role ?? null]);
  await audit(pool, admin.id, 'user.changed', `user ${id}`, body);
  res.json({ ok: true });
});
