import { Router, type Request } from 'express';
import { z } from 'zod';
import { inTransaction, pool } from '../db';
import { conflict, forbidden, notFound } from '../errors';
import { allow, currentUser, requireLogin } from '../middleware';
import { can } from '../permissions';
import { audit, notify, reference } from '../services/records';
import * as v from '../validation';

export const complaints = Router();
complaints.use(requireLogin);
const late = `(c.status <> 'resolved' AND c.due_at < now())`;

/** Customers see their own, support sees all, and the manager sees only the late ones. */
function visible(req: Request) {
  const user = currentUser(req);
  if (can(user.role, 'own:bank')) return { sql: 'c.user_id = $1', id: user.id };
  if (can(user.role, 'complaint:handle')) return { sql: '$1::int IS NOT NULL', id: user.id };
  if (can(user.role, 'complaint:escalated')) return { sql: `$1::int IS NOT NULL AND ${late}`, id: user.id };
  throw forbidden();
}

complaints.get('/', async (req, res) => {
  const see = visible(req);
  const rows = (await pool.query(
    `SELECT c.id, c.category, c.subject, c.status, c.transaction_id, c.due_at, c.created_at, ${late} AS escalated, u.full_name AS customer, s.full_name AS handled_by
     FROM complaints c JOIN users u ON u.id = c.user_id LEFT JOIN users s ON s.id = c.assigned_to WHERE ${see.sql} ORDER BY c.status = 'resolved', c.due_at LIMIT 100`, [see.id])).rows;
  res.json(rows.map((c) => ({ ...c, reference: reference('CMP', c.id) })));
});

complaints.post('/', allow('own:bank'), async (req, res) => {
  const user = currentUser(req);
  const body = z.object({
    category: z.enum(['unauthorised_transaction', 'transfer_problem', 'cash_deposit', 'loan', 'account', 'other']),
    subject: z.string().trim().min(5).max(120), message: z.string().trim().min(5).max(2000), transactionId: v.id.optional(),
  }).parse(req.body);
  const complaint = await inTransaction(async (db) => {
    if (body.transactionId) {
      const own = await db.query('SELECT 1 FROM ledger_entries e JOIN accounts a ON a.id = e.account_id WHERE e.transaction_id = $1 AND a.user_id = $2', [body.transactionId, user.id]);
      if (!own.rowCount) throw notFound('Transaction');
    }
    const days = body.category === 'unauthorised_transaction' ? 1 : 3;
    const saved = (await db.query(
      `INSERT INTO complaints (user_id, category, subject, transaction_id, due_at) VALUES ($1, $2, $3, $4, now() + make_interval(days => $5)) RETURNING id, status, due_at`,
      [user.id, body.category, body.subject, body.transactionId ?? null, days])).rows[0];
    await db.query('INSERT INTO complaint_messages (complaint_id, author_id, body) VALUES ($1, $2, $3)', [saved.id, user.id, body.message]);
    await notify(db, user.id, `Complaint received. Your tracking number is ${reference('CMP', saved.id)}.`);
    await audit(db, user.id, 'complaint.created', reference('CMP', saved.id), { category: body.category });
    return saved;
  });
  res.status(201).json({ ...complaint, reference: reference('CMP', complaint.id) });
});

async function find(req: Request) {
  const see = visible(req);
  const found = (await pool.query(`SELECT c.*, ${late} AS escalated FROM complaints c WHERE ${see.sql} AND c.id = $2`, [see.id, v.id.parse(req.params.id)])).rows[0];
  if (!found) throw notFound('Complaint');
  return found;
}
complaints.get('/:id', async (req, res) => {
  const complaint = await find(req);
  const messages = (await pool.query('SELECT m.id, m.body, m.created_at, u.full_name AS author, u.role FROM complaint_messages m JOIN users u ON u.id = m.author_id WHERE m.complaint_id = $1 ORDER BY m.id', [complaint.id])).rows;
  res.json({ ...complaint, reference: reference('CMP', complaint.id), messages });
});
complaints.post('/:id/messages', async (req, res) => {
  const user = currentUser(req);
  const complaint = await find(req);
  const { body } = z.object({ body: z.string().trim().min(1).max(2000) }).parse(req.body);
  if (complaint.status === 'resolved') throw conflict('This complaint is closed. Please open a new one.');
  await inTransaction(async (db) => {
    await db.query('INSERT INTO complaint_messages (complaint_id, author_id, body) VALUES ($1, $2, $3)', [complaint.id, user.id, body]);
    if (user.role !== 'customer') {
      await db.query(`UPDATE complaints SET status = 'in_progress', assigned_to = coalesce(assigned_to, $2) WHERE id = $1 AND status = 'open'`, [complaint.id, user.id]);
      await notify(db, complaint.user_id, `New reply on ${reference('CMP', complaint.id)}.`);
    }
  });
  res.status(201).json({ ok: true });
});
complaints.post('/:id/resolve', async (req, res) => {
  const user = currentUser(req);
  if (user.role === 'customer') throw forbidden();
  const complaint = await find(req);
  const { answer } = z.object({ answer: v.reason }).parse(req.body);
  await inTransaction(async (db) => {
    const done = await db.query(`UPDATE complaints SET status = 'resolved', resolved_at = now(), assigned_to = coalesce(assigned_to, $2) WHERE id = $1 AND status <> 'resolved'`, [complaint.id, user.id]);
    if (!done.rowCount) throw conflict('This complaint is already closed.');
    await db.query('INSERT INTO complaint_messages (complaint_id, author_id, body) VALUES ($1, $2, $3)', [complaint.id, user.id, answer]);
    await notify(db, complaint.user_id, `${reference('CMP', complaint.id)} is resolved: ${answer}`);
    await audit(db, user.id, 'complaint.resolved', reference('CMP', complaint.id));
  });
  res.json({ ok: true });
});
