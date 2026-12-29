import { rules } from '../config';
import { inTransaction, type Db } from '../db';
import { AppError, conflict, notFound } from '../errors';
import type { User } from '../middleware';
import { bankAccount, post } from './ledger';
import { audit, mask, notify, reference, taka } from './records';

type Kind = 'deposit' | 'withdrawal';
const columns = 'id, kind, account_id, amount, note, status, created_at';

/** Moves the money, updates the cash the drawer should hold, and tells the customer straight away. */
async function complete(db: Db, r: { id: number; kind: Kind; account_id: number; amount: number; note: string; drawer_id: number; requested_by: number }) {
  const cash = await bankAccount(db, 'CASH');
  const isDeposit = r.kind === 'deposit';
  const posted = await post(db, {
    kind: r.kind, fromId: isDeposit ? cash : r.account_id, toId: isDeposit ? r.account_id : cash,
    amount: r.amount, note: r.note, performedBy: r.requested_by, key: `cash:${r.id}`,
  });
  await db.query('UPDATE cash_drawers SET expected = expected + $2 WHERE id = $1', [r.drawer_id, isDeposit ? r.amount : -r.amount]);
  const account = (await db.query('SELECT user_id, account_number, balance FROM accounts WHERE id = $1', [r.account_id])).rows[0];
  await notify(db, account.user_id, `Cash ${r.kind} of ${taka(r.amount)} on ${mask(account.account_number)}. Receipt ${reference('CSH', r.id)}. Balance ${taka(account.balance)}. If the amount is wrong, tell us before you leave the counter.`);
  return posted.id;
}

async function lockDrawer(db: Db, where: 'teller_id' | 'id', value: number) {
  const drawer = (await db.query(`SELECT id, expected FROM cash_drawers WHERE ${where} = $1 AND closed_at IS NULL FOR UPDATE`, [value])).rows[0];
  if (!drawer) throw conflict('Open a cash drawer first.');
  return drawer;
}

function requireDrawerCash(drawer: { expected: number }, kind: Kind, amount: number) {
  if (kind === 'withdrawal' && drawer.expected < amount) throw conflict('There is not enough cash in the drawer.');
}

export async function handleCash(teller: User, input: { kind: Kind; accountNumber: string; amount: number; note: string }, key: string) {
  return inTransaction(async (db) => {
    const drawer = await lockDrawer(db, 'teller_id', teller.id);
    const account = (await db.query(`SELECT id, status, user_id FROM accounts WHERE account_number = $1 AND type <> 'internal'`, [input.accountNumber])).rows[0];
    if (!account) throw notFound('Account');
    const before = (await db.query(`SELECT ${columns} FROM cash_requests WHERE requested_by = $1 AND idempotency_key = $2`, [teller.id, key])).rows[0];
    if (before) {
      if (before.account_id !== account.id || before.amount !== input.amount || before.kind !== input.kind) throw conflict('This payment key was already used for something else.');
      return before;
    }
    if (account.status !== 'active') throw conflict(`This account is ${account.status}.`);
    requireDrawerCash(drawer, input.kind, input.amount);

    const needsManager = input.amount > rules.cashApprovalLimit;
    const request = (await db.query(
      `INSERT INTO cash_requests (kind, account_id, amount, note, status, drawer_id, requested_by, idempotency_key)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
      [input.kind, account.id, input.amount, input.note, needsManager ? 'pending' : 'completed', drawer.id, teller.id, key])).rows[0];
    if (!needsManager) await db.query('UPDATE cash_requests SET transaction_id = $2 WHERE id = $1', [request.id, await complete(db, request)]);
    await audit(db, teller.id, needsManager ? 'cash.waiting' : `cash.${input.kind}`, reference('CSH', request.id), { amount: input.amount });
    return (await db.query(`SELECT ${columns} FROM cash_requests WHERE id = $1`, [request.id])).rows[0];
  });
}

export async function decideCash(manager: User, requestId: number, approve: boolean) {
  return inTransaction(async (db) => {
    const request = (await db.query('SELECT * FROM cash_requests WHERE id = $1 FOR UPDATE', [requestId])).rows[0];
    // A branch manager decides only for the tellers of the same branch.
    const teller = request && (await db.query('SELECT branch_id FROM users WHERE id = $1', [request.requested_by])).rows[0];
    if (!request || (manager.branch_id && teller.branch_id && teller.branch_id !== manager.branch_id)) throw notFound('Request');
    if (request.status !== 'pending') throw conflict('This request was already decided.');
    if (request.requested_by === manager.id) throw new AppError(403, 'You cannot approve your own request.');
    let transactionId: number | null = null;
    if (approve) {
      requireDrawerCash(await lockDrawer(db, 'id', request.drawer_id), request.kind, request.amount);
      transactionId = await complete(db, request);
    }
    await db.query('UPDATE cash_requests SET status = $2, transaction_id = $3, decided_by = $4 WHERE id = $1', [requestId, approve ? 'completed' : 'rejected', transactionId, manager.id]);
    await audit(db, manager.id, approve ? 'cash.approved' : 'cash.rejected', reference('CSH', requestId));
  });
}

export async function closeDrawer(teller: User, counted: number) {
  return inTransaction(async (db) => {
    const drawer = (await db.query('SELECT id, expected FROM cash_drawers WHERE teller_id = $1 AND closed_at IS NULL FOR UPDATE', [teller.id])).rows[0];
    if (!drawer) throw conflict('You have no open drawer.');
    if ((await db.query(`SELECT 1 FROM cash_requests WHERE drawer_id = $1 AND status = 'pending'`, [drawer.id])).rowCount) {
      throw conflict('A large cash request is still waiting for the manager.');
    }
    await db.query('UPDATE cash_drawers SET counted = $2, closed_at = now() WHERE id = $1', [drawer.id, counted]);
    const difference = counted - drawer.expected;
    await audit(db, teller.id, difference ? 'drawer.mismatch' : 'drawer.closed', `drawer ${drawer.id}`, { expected: drawer.expected, counted, difference });
    return { id: drawer.id, expected: drawer.expected, counted, difference };
  });
}
