import bcrypt from 'bcryptjs';
import { Router } from 'express';
import { z } from 'zod';
import { inTransaction, pool } from '../db';
import { conflict, forbidden, notFound } from '../errors';
import { allow, currentUser } from '../middleware';
import { decideBook, payCheque, requestBook, stopCheque, tellCheque } from '../services/cheques';
import { creditHistory } from '../services/credit-history';
import { audit, notify } from '../services/records';
import { checkPin } from '../services/security';
import { checkCode, encrypt, hashCode, newSecret } from '../services/two-step';
import * as v from '../validation';

export const profile = Router();
profile.use(allow('own:bank'));
const pinOf = (body: unknown) => z.object({ pin: v.pin }).parse(body).pin;
const chequeNumber = z.coerce.number().int().min(1_000_001).max(9_999_999_999);

// ---- Papers (KYC) and nominee ----
const papers = z.object({
  birthDate: z.iso.date().refine((d) => d >= '1900-01-01' && Date.parse(d) < Date.now() - 18 * 365.25 * 86_400_000, 'You must be 18 or older.'),
  phone: z.string().regex(/^01[3-9]\d{8}$/, 'Enter a mobile number such as 01712345678.'),
  address: z.string().trim().min(10, 'Write the full address.').max(300), occupation: z.string().trim().min(2, 'Write your work.').max(80),
  nid: z.string().regex(/^(\d{10}|\d{13}|\d{17})$/, 'A national ID number has 10, 13 or 17 digits.'),
  nomineeName: v.fullName, nomineeRelation: z.enum(['Father', 'Mother', 'Husband or wife', 'Child', 'Brother or sister', 'Other']),
});
profile.get('/kyc', async (req, res) => {
  res.json({ papers: (await pool.query('SELECT birth_date, phone, address, occupation, nid_last4, nominee_name, nominee_relation, status, note, updated_at FROM kyc WHERE user_id = $1', [currentUser(req).id])).rows[0] ?? null });
});
profile.post('/kyc', async (req, res) => {
  const user = currentUser(req), b = papers.parse(req.body);
  await pool.query(
    `INSERT INTO kyc (user_id, birth_date, phone, address, occupation, nid_last4, nominee_name, nominee_relation) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     ON CONFLICT (user_id) DO UPDATE SET birth_date = $2, phone = $3, address = $4, occupation = $5, nid_last4 = $6, nominee_name = $7, nominee_relation = $8, status = 'submitted', note = NULL, reviewed_by = NULL, updated_at = now()`,
    [user.id, b.birthDate, b.phone, b.address, b.occupation, b.nid.slice(-4), b.nomineeName, b.nomineeRelation]);
  await audit(pool, user.id, 'kyc.sent');
  res.status(201).json({ ok: true });
});
profile.get('/credit-history', async (req, res) => { res.json(await creditHistory(pool, currentUser(req).id)); });

// ---- Cheques ----
profile.get('/cheques', async (req, res) => {
  const id = currentUser(req).id;
  const [books, cheques] = await Promise.all([
    pool.query('SELECT b.id, b.leaves, b.status, b.created_at, a.account_number FROM cheque_books b JOIN accounts a ON a.id = b.account_id WHERE b.user_id = $1 ORDER BY b.id DESC', [id]),
    pool.query('SELECT q.number, q.status, q.told_amount, q.told_payee, q.amount, q.returned, a.account_number FROM cheques q JOIN accounts a ON a.id = q.account_id WHERE a.user_id = $1 ORDER BY q.number DESC LIMIT 60', [id]),
  ]);
  res.json({ books: books.rows, cheques: cheques.rows });
});
profile.post('/cheque-books', async (req, res) => {
  const b = z.object({ accountId: v.id, leaves: z.union([z.literal(10), z.literal(25)]) }).parse(req.body);
  await checkPin(currentUser(req).id, pinOf(req.body));
  res.status(201).json(await requestBook(currentUser(req), b.accountId, b.leaves));
});
profile.post('/cheques/:number/tell', async (req, res) => {
  const b = z.object({ amount: v.amount, payee: v.fullName }).parse(req.body);
  await checkPin(currentUser(req).id, pinOf(req.body));
  await tellCheque(currentUser(req), chequeNumber.parse(req.params.number), b.amount, b.payee);
  res.json({ ok: true });
});
profile.post('/cheques/:number/stop', async (req, res) => { await stopCheque(currentUser(req), chequeNumber.parse(req.params.number)); res.json({ ok: true }); });

// ---- Two-step login ----
profile.get('/two-step', async (req, res) => { res.json({ on: (await pool.query('SELECT totp_on FROM users WHERE id = $1', [currentUser(req).id])).rows[0].totp_on }); });
profile.post('/two-step/start', async (req, res) => {
  const user = currentUser(req);
  if (user.is_demo) throw forbidden('Demo logins cannot be changed.');
  const secret = newSecret();
  const saved = await pool.query('UPDATE users SET totp_secret = $2, totp_last_step = 0 WHERE id = $1 AND NOT totp_on', [user.id, await encrypt(secret)]);
  if (!saved.rowCount) throw conflict('Two-step login is already on.');
  res.json({ secret, link: `otpauth://totp/${encodeURIComponent(`Bank of North Bengal:${user.email}`)}?secret=${secret}&issuer=${encodeURIComponent('Bank of North Bengal')}` });
});
profile.post('/two-step/confirm', async (req, res) => {
  const user = currentUser(req);
  const { code } = z.object({ code: z.string().regex(/^\d{6}$/, 'The code has 6 digits.') }).parse(req.body);
  if (!(await checkCode(pool, user.id, code))) throw forbidden('The code is not correct. Wait for a new one and try again.');
  const codes = Array.from({ length: 6 }, () => [...crypto.getRandomValues(new Uint8Array(10))].map((n) => 'abcdefghjkmnpqrstuvwxyz23456789'[n % 31]).join(''));
  await inTransaction(async (db) => {
    const saved = await db.query('UPDATE users SET totp_on = true WHERE id = $1 AND NOT totp_on', [user.id]);
    if (!saved.rowCount) throw conflict('Two-step login is already on.');
    await db.query('DELETE FROM recovery_codes WHERE user_id = $1', [user.id]);
    for (const c of codes) await db.query('INSERT INTO recovery_codes (user_id, code_hash) VALUES ($1, $2)', [user.id, await hashCode(c)]);
    await audit(db, user.id, 'two_step.on');
    await notify(db, user.id, 'Two-step login is on.');
  });
  res.json({ recoveryCodes: codes });
});
profile.post('/two-step/off', async (req, res) => {
  const user = currentUser(req);
  const b = z.object({ password: z.string().max(200), code: z.string().max(20) }).parse(req.body);
  const saved = (await pool.query('SELECT password_hash FROM users WHERE id = $1', [user.id])).rows[0];
  if (!(await bcrypt.compare(b.password, saved.password_hash)) || !(await checkCode(pool, user.id, b.code))) throw forbidden('The password or code is not correct.');
  await pool.query('UPDATE users SET totp_on = false, totp_secret = NULL WHERE id = $1', [user.id]);
  await audit(pool, user.id, 'two_step.off');
  await notify(pool, user.id, 'Two-step login is off. If this was not you, lock your account now.');
  res.json({ ok: true });
});

// ---- Staff ----
export const staffProfile = Router();
staffProfile.get('/kyc', allow('kyc:review'), async (req, res) => {
  const branch = currentUser(req).branch_id;
  res.json((await pool.query(
    `SELECT k.user_id AS id, u.full_name AS customer, k.birth_date, k.phone, k.address, k.occupation, k.nid_last4, k.nominee_name, k.nominee_relation, k.status, k.updated_at FROM kyc k JOIN users u ON u.id = k.user_id
     WHERE k.status = 'submitted' AND ($1::int IS NULL OR NOT EXISTS (SELECT 1 FROM accounts a WHERE a.user_id = k.user_id) OR EXISTS (SELECT 1 FROM accounts a WHERE a.user_id = k.user_id AND a.branch_id = $1)) ORDER BY k.updated_at`, [branch])).rows);
});
staffProfile.post('/kyc/:id/decision', allow('kyc:review'), async (req, res) => {
  const manager = currentUser(req), id = v.id.parse(req.params.id), b = z.object({ approve: z.boolean(), note: v.reason }).parse(req.body);
  await inTransaction(async (db) => {
    const done = await db.query(
      `UPDATE kyc SET status = $2, note = $3, reviewed_by = $4, updated_at = now() WHERE user_id = $1 AND status = 'submitted'
       AND ($5::int IS NULL OR NOT EXISTS (SELECT 1 FROM accounts a WHERE a.user_id = kyc.user_id) OR EXISTS (SELECT 1 FROM accounts a WHERE a.user_id = kyc.user_id AND a.branch_id = $5)) RETURNING user_id`,
      [id, b.approve ? 'approved' : 'declined', b.note, manager.id, manager.branch_id]);
    if (!done.rowCount) throw conflict('These papers are not waiting for you.');
    await notify(db, id, b.approve ? 'Your papers are checked and approved.' : `Your papers were sent back. Reason: ${b.note}`);
    await audit(db, manager.id, b.approve ? 'kyc.approved' : 'kyc.declined', `user ${id}`, { note: b.note });
  });
  res.json({ ok: true });
});
staffProfile.get('/cheque-books', allow('cheque:handle'), async (_req, res) => {
  res.json((await pool.query(`SELECT b.id, b.leaves, b.status, b.created_at, u.full_name AS customer, a.account_number FROM cheque_books b JOIN users u ON u.id = b.user_id JOIN accounts a ON a.id = b.account_id WHERE b.status = 'requested' ORDER BY b.id`)).rows);
});
staffProfile.post('/cheque-books/:id/decision', allow('cheque:handle'), async (req, res) => {
  await decideBook(currentUser(req), v.id.parse(req.params.id), z.object({ approve: z.boolean() }).parse(req.body).approve);
  res.json({ ok: true });
});
staffProfile.post('/cheques/pay', allow('cheque:handle'), async (req, res) => {
  const b = z.object({ number: chequeNumber, amount: v.amount, toAccountNumber: v.accountNumber }).parse(req.body);
  res.status(201).json(await payCheque(currentUser(req), b));
});
staffProfile.get('/credit-history/:userId', allow('credit:view'), async (req, res) => {
  const id = v.id.parse(req.params.userId);
  if (!(await pool.query(`SELECT 1 FROM users WHERE id = $1 AND role = 'customer'`, [id])).rowCount) throw notFound('Customer');
  await audit(pool, currentUser(req).id, 'credit.viewed', `user ${id}`);
  res.json(await creditHistory(pool, id));
});
