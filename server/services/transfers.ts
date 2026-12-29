import { rules } from '../config';
import { inTransaction, type Db } from '../db';
import { AppError, badRequest, conflict, notFound } from '../errors';
import type { User } from '../middleware';
import { lockAccounts, post, type Account } from './ledger';
import { audit, mask, notify, reference, taka } from './records';
import { requireService, requireUnlocked } from './security';

type Input = { fromAccountId: number; toAccountNumber: string; amount: number; note: string };
const columns = 'id, from_account_id, to_account_id, amount, note, status, risk_reasons, decision_note, created_at';

/** Reasons why a person should look at this transfer first. An empty list means it can go straight through. */
async function findRisks(db: Db, from: Account, to: Account, amount: number): Promise<string[]> {
  if (from.user_id === to.user_id) return [];
  const reasons: string[] = [];
  const history = (await db.query(
    `SELECT EXISTS (SELECT 1 FROM transfers t JOIN accounts a ON a.id = t.from_account_id
                    WHERE a.user_id = $1 AND t.to_account_id = $2 AND t.status = 'completed' AND t.created_at < now() - interval '24 hours') AS known,
            (SELECT coalesce(sum(t.amount), 0)::bigint FROM transfers t JOIN accounts a ON a.id = t.from_account_id
             WHERE a.user_id = $1 AND t.to_account_id = $2 AND t.status <> 'rejected' AND t.created_at > now() - interval '24 hours') AS sent_today,
            (SELECT count(*)::int FROM transfers t JOIN accounts a ON a.id = t.from_account_id JOIN accounts b ON b.id = t.to_account_id
             WHERE a.user_id = $1 AND b.user_id <> $1 AND t.created_at > now() - interval '10 minutes') AS recent`,
    [from.user_id, to.id])).rows[0];
  if (!history.known && history.sent_today + amount > rules.newRecipientLimit) reasons.push('Large amount to a new recipient');
  if (history.recent >= rules.rapidTransfers) reasons.push('Many transfers in a few minutes');
  return reasons;
}

async function complete(db: Db, transferId: number, from: Account, to: Account, amount: number, note: string, customerId: number) {
  const posted = await post(db, { kind: 'transfer', fromId: from.id, toId: to.id, amount, note, performedBy: customerId, key: `transfer:${transferId}` });
  await notify(db, from.user_id, `${taka(amount)} sent to ${mask(to.account_number)}. Ref ${reference('TRF', transferId)}. Balance ${taka(posted.balances.get(from.id)!)}. Not you? Lock your account now.`);
  await notify(db, to.user_id, `${taka(amount)} received from ${mask(from.account_number)}. Ref ${reference('TRF', transferId)}.`);
  return posted.id;
}

export const requestTransfer = (user: User, input: Input, key: string) => inTransaction((db) => transferIn(db, user, input, key));

/** The same work inside a transaction that is already open, for scheduled transfers. */
export async function transferIn(db: Db, user: Pick<User, 'id'>, input: Input, key: string) {
  await requireUnlocked(db, user.id);
  const target = await db.query(`SELECT id FROM accounts WHERE account_number = $1 AND type <> 'internal'`, [input.toAccountNumber]);
  const accounts = await lockAccounts(db, [input.fromAccountId, target.rows[0]?.id ?? 0]);
  const from = accounts.get(input.fromAccountId);
  if (!from || from.user_id !== user.id) throw notFound('Account');
  const to = accounts.get(target.rows[0]?.id);
  if (!to) throw notFound('Recipient account');

  // The same key again means a double click or a lost connection: return the first result.
  const before = (await db.query(`SELECT ${columns} FROM transfers WHERE requested_by = $1 AND idempotency_key = $2`, [user.id, key])).rows[0];
  if (before) {
    if (before.from_account_id !== from.id || before.to_account_id !== to.id || before.amount !== input.amount) {
      throw conflict('This payment key was already used for a different transfer.');
    }
    return before;
  }

  await requireService(db, 'transfers');
  if (from.id === to.id) throw badRequest('Choose a different account to send to.');
  if (from.status !== 'active') throw conflict(`Your account is ${from.status}.`);
  if (to.status !== 'active') throw conflict('The recipient account cannot receive money now.');
  if (from.balance < input.amount) throw new AppError(422, 'There is not enough balance.');
  if (input.amount > rules.transferLimit) throw new AppError(422, `One transfer can be up to ${taka(rules.transferLimit)}.`);
  const today = (await db.query(
    `SELECT coalesce(sum(amount), 0)::bigint AS total FROM transfers WHERE from_account_id = $1 AND status <> 'rejected'
     AND created_at >= date_trunc('day', now() AT TIME ZONE 'Asia/Dhaka') AT TIME ZONE 'Asia/Dhaka'`, [from.id])).rows[0].total;
  if (today + input.amount > rules.dailyTransferLimit) throw new AppError(422, `The daily limit is ${taka(rules.dailyTransferLimit)}. You can send ${taka(Math.max(0, rules.dailyTransferLimit - today))} more today.`);

  const risks = await findRisks(db, from, to, input.amount);
  const id: number = (await db.query(
    `INSERT INTO transfers (from_account_id, to_account_id, amount, note, status, risk_reasons, requested_by, idempotency_key)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
    [from.id, to.id, input.amount, input.note, risks.length ? 'under_review' : 'completed', risks, user.id, key])).rows[0].id;

  if (risks.length) {
    await notify(db, user.id, `Your transfer ${reference('TRF', id)} of ${taka(input.amount)} is waiting for a safety check. No money has left your account. Not you? Lock your account now.`);
  } else {
    const transactionId = await complete(db, id, from, to, input.amount, input.note, user.id);
    await db.query('UPDATE transfers SET transaction_id = $2 WHERE id = $1', [id, transactionId]);
  }
  await audit(db, user.id, risks.length ? 'transfer.held' : 'transfer.completed', reference('TRF', id), { amount: input.amount, risks });
  return (await db.query(`SELECT ${columns} FROM transfers WHERE id = $1`, [id])).rows[0];
}

/** A risk officer releases or rejects a held transfer. All checks run again because things may have changed. */
export async function decideTransfer(officer: User, transferId: number, approve: boolean, note: string) {
  return inTransaction(async (db) => {
    const transfer = (await db.query('SELECT * FROM transfers WHERE id = $1 FOR UPDATE', [transferId])).rows[0];
    if (!transfer) throw notFound('Transfer');
    if (transfer.status !== 'under_review') throw conflict('This transfer was already decided.');
    let transactionId: number | null = null;
    if (approve) {
      await requireUnlocked(db, transfer.requested_by);
      await requireService(db, 'transfers');
      const accounts = await lockAccounts(db, [transfer.from_account_id, transfer.to_account_id]);
      transactionId = await complete(db, transferId, accounts.get(transfer.from_account_id)!, accounts.get(transfer.to_account_id)!, transfer.amount, transfer.note, transfer.requested_by);
    } else {
      await notify(db, transfer.requested_by, `Your transfer ${reference('TRF', transferId)} was stopped. No money left your account. Reason: ${note}`);
    }
    await db.query('UPDATE transfers SET status = $2, transaction_id = $3, decided_by = $4, decision_note = $5, decided_at = now() WHERE id = $1',
      [transferId, approve ? 'completed' : 'rejected', transactionId, officer.id, note]);
    await audit(db, officer.id, approve ? 'transfer.released' : 'transfer.rejected', reference('TRF', transferId), { note });
  });
}
