import bcrypt from 'bcryptjs';
import { Router, type Request } from 'express';
import { z } from 'zod';
import { inTransaction, pool } from '../db';
import { conflict, forbidden, notFound } from '../errors';
import { allow, currentUser, idempotencyKey } from '../middleware';
import { applyForLoan, repayLoan } from '../services/loans';
import { audit, mask, notify, reference } from '../services/records';
import { checkPin, hash, requireService } from '../services/security';
import { entries, statementPdf } from '../services/statement';
import { requestTransfer } from '../services/transfers';
import * as v from '../validation';

export const customer = Router();
customer.use(allow('own:bank'));

/** Finds the account only if it belongs to this customer. Someone else's account looks like it does not exist. */
async function ownAccount(req: Request): Promise<number> {
  const id = v.id.parse(req.params.id);
  if (!(await pool.query('SELECT 1 FROM accounts WHERE id = $1 AND user_id = $2', [id, currentUser(req).id])).rowCount) throw notFound('Account');
  return id;
}

// ---- Accounts ----
customer.get('/accounts', async (req, res) => {
  res.json((await pool.query('SELECT a.id, a.account_number, a.type, a.status, a.balance, a.created_at, b.name AS branch FROM accounts a JOIN branches b ON b.id = a.branch_id WHERE a.user_id = $1 ORDER BY a.id', [currentUser(req).id])).rows);
});
customer.post('/accounts', async (req, res) => {
  const user = currentUser(req);
  const { type, branchId } = z.object({ type: z.enum(['savings', 'current']), branchId: z.number().int().min(1).max(4).default(1) }).parse(req.body);
  const account = await inTransaction(async (db) => {
    await requireService(db, 'new_accounts');
    await db.query('SELECT 1 FROM users WHERE id = $1 FOR UPDATE', [user.id]);
    const waiting = await db.query(`SELECT 1 FROM accounts WHERE user_id = $1 AND status = 'pending'`, [user.id]);
    if (waiting.rowCount) throw conflict('You already have an account waiting for approval.');
    const saved = (await db.query('INSERT INTO accounts (user_id, type, branch_id) VALUES ($1, $2, $3) RETURNING id, account_number, type, status, balance', [user.id, type, branchId])).rows[0];
    await audit(db, user.id, 'account.requested', saved.account_number);
    return saved;
  });
  res.status(201).json(account);
});
customer.get('/accounts/:id/entries', async (req, res) => {
  res.json(await entries(await ownAccount(req), 20, (v.page.parse(req.query.page) - 1) * 20));
});
customer.get('/accounts/:id/statement.pdf', async (req, res) => {
  const { name, pdf } = await statementPdf(await ownAccount(req));
  res.type('pdf').attachment(name);
  pdf.pipe(res);
});
customer.get('/accounts/:id/spending', async (req, res) => {
  res.json((await pool.query(
    `SELECT to_char(created_at AT TIME ZONE 'Asia/Dhaka', 'YYYY-MM') AS month,
            coalesce(sum(amount) FILTER (WHERE amount > 0), 0)::bigint AS money_in, coalesce(-sum(amount) FILTER (WHERE amount < 0), 0)::bigint AS money_out
     FROM ledger_entries WHERE account_id = $1 AND created_at > now() - interval '6 months' GROUP BY 1 ORDER BY 1`, [await ownAccount(req)])).rows);
});

// ---- PIN and emergency lock ----
customer.post('/pin', async (req, res) => {
  const user = currentUser(req);
  if (user.is_demo) throw forbidden('Demo logins cannot be changed.');
  const body = z.object({ password: z.string().max(200), pin: v.pin }).parse(req.body);
  const saved = (await pool.query('SELECT password_hash FROM users WHERE id = $1', [user.id])).rows[0];
  if (!(await bcrypt.compare(body.password, saved.password_hash))) throw forbidden('The password is not correct.');
  await pool.query('UPDATE users SET pin_hash = $2 WHERE id = $1', [user.id, await hash(body.pin)]);
  await audit(pool, user.id, 'pin.changed');
  await notify(pool, user.id, 'Your transaction PIN was changed.');
  res.json({ ok: true });
});
customer.post('/lock', async (req, res) => {
  const user = currentUser(req);
  // Lock first and save it, then stop the transfers that were still waiting.
  await pool.query('UPDATE users SET digital_locked = true WHERE id = $1', [user.id]);
  const stopped = await pool.query(
    `UPDATE transfers SET status = 'rejected', decision_note = 'Customer locked the account', decided_at = now() WHERE requested_by = $1 AND status = 'under_review' RETURNING id`, [user.id]);
  const payments = await pool.query(`UPDATE payments SET status = 'rejected', decision_note = 'Customer locked the account' WHERE user_id = $1 AND status = 'under_review' RETURNING id`, [user.id]);
  await pool.query(`UPDATE debit_cards SET status = 'locked' WHERE user_id = $1 AND status = 'active'`, [user.id]);
  const count = (stopped.rowCount ?? 0) + (payments.rowCount ?? 0);
  await audit(pool, user.id, 'customer.locked', '', { stoppedTransfers: count });
  await notify(pool, user.id, 'Your account is locked. No money can be sent until the bank talks to you.');
  res.json({ ok: true, stoppedTransfers: count });
});
customer.get('/logins', async (req, res) => {
  res.json((await pool.query('SELECT success, ip, device, created_at FROM login_events WHERE user_id = $1 ORDER BY id DESC LIMIT 20', [currentUser(req).id])).rows);
});

// ---- Transfers ----
customer.get('/recipient/:accountNumber', async (req, res) => {
  // Shows part of the name, so the customer can notice a wrong number before sending.
  const found = (await pool.query(
    `SELECT u.full_name, a.account_number FROM accounts a JOIN users u ON u.id = a.user_id WHERE a.account_number = $1 AND a.status = 'active'`,
    [v.accountNumber.parse(req.params.accountNumber)])).rows[0];
  if (!found) throw notFound('Recipient account');
  res.json({ name: found.full_name.split(/\s+/).map((w: string) => [...w][0] + '***').join(' '), account: mask(found.account_number) });
});
customer.post('/transfers', async (req, res) => {
  const user = currentUser(req);
  const body = z.object({ fromAccountId: v.id, toAccountNumber: v.accountNumber, amount: v.amount, note: v.note, pin: v.pin }).parse(req.body);
  const key = idempotencyKey(req);
  await checkPin(user.id, body.pin);
  const transfer = await requestTransfer(user, body, key);
  res.status(201).json({ ...transfer, reference: reference('TRF', transfer.id) });
});
customer.get('/transfers', async (req, res) => {
  const rows = (await pool.query(
    `SELECT t.id, t.amount, t.note, t.status, t.risk_reasons, t.decision_note, t.created_at, b.account_number AS to_account
     FROM transfers t JOIN accounts b ON b.id = t.to_account_id WHERE t.requested_by = $1 ORDER BY t.id DESC LIMIT 50`, [currentUser(req).id])).rows;
  res.json(rows.map((t) => ({ ...t, reference: reference('TRF', t.id) })));
});
customer.get('/beneficiaries', async (req, res) => {
  res.json((await pool.query('SELECT b.id, b.nickname, a.account_number FROM beneficiaries b JOIN accounts a ON a.id = b.account_id WHERE b.user_id = $1 ORDER BY b.nickname', [currentUser(req).id])).rows);
});
customer.post('/beneficiaries', async (req, res) => {
  const body = z.object({ nickname: z.string().trim().min(1).max(50), accountNumber: v.accountNumber }).parse(req.body);
  const account = (await pool.query(`SELECT id FROM accounts WHERE account_number = $1 AND status = 'active'`, [body.accountNumber])).rows[0];
  if (!account) throw notFound('Recipient account');
  const saved = await pool.query('INSERT INTO beneficiaries (user_id, nickname, account_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING RETURNING id, nickname', [currentUser(req).id, body.nickname, account.id]);
  if (!saved.rowCount) throw conflict('This recipient is already saved.');
  res.status(201).json(saved.rows[0]);
});
customer.delete('/beneficiaries/:id', async (req, res) => {
  const gone = await pool.query('DELETE FROM beneficiaries WHERE id = $1 AND user_id = $2', [v.id.parse(req.params.id), currentUser(req).id]);
  if (!gone.rowCount) throw notFound('Recipient');
  res.json({ ok: true });
});

// ---- Loans ----
customer.get('/loans', async (req, res) => {
  const id = currentUser(req).id;
  const [loans, plan] = await Promise.all([
    pool.query('SELECT id, principal, months, annual_rate, total_payable, outstanding, purpose, status, created_at FROM loans WHERE user_id = $1 ORDER BY id DESC', [id]),
    pool.query('SELECT i.loan_id, i.n, i.due_day, i.amount, i.paid, i.was_late FROM loan_instalments i JOIN loans l ON l.id = i.loan_id WHERE l.user_id = $1 ORDER BY i.loan_id, i.n', [id]),
  ]);
  res.json(loans.rows.map((l) => ({ ...l, instalments: plan.rows.filter((i) => i.loan_id === l.id) })));
});
customer.post('/loans', async (req, res) => {
  const body = z.object({ accountId: v.id, amount: v.amount, months: z.number().int().min(3).max(60), purpose: v.reason, pin: v.pin }).parse(req.body);
  await checkPin(currentUser(req).id, body.pin);
  res.status(201).json(await applyForLoan(currentUser(req), body));
});
customer.post('/loans/:id/repayments', async (req, res) => {
  const body = z.object({ amount: v.amount, pin: v.pin }).parse(req.body);
  const key = idempotencyKey(req);
  await checkPin(currentUser(req).id, body.pin);
  res.status(201).json(await repayLoan(currentUser(req), v.id.parse(req.params.id), body.amount, key));
});
