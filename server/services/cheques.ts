import { rules } from '../config';
import { inTransaction } from '../db';
import { AppError, conflict, notFound } from '../errors';
import type { User } from '../middleware';
import { lockAccounts, post } from './ledger';
import { audit, notify, taka } from './records';
import { requireUnlocked } from './security';

type Cheque = { number: number; account_id: number; status: string; told_amount: number | null; told_payee: string | null; amount: number | null; transaction_id: number | null };
const sameName = (a: string, b: string) => a.trim().toLowerCase().replace(/\s+/g, ' ') === b.trim().toLowerCase().replace(/\s+/g, ' ');

export async function requestBook(user: User, accountId: number, leaves: number) {
  return inTransaction(async (db) => {
    const account = (await lockAccounts(db, [accountId])).get(accountId);
    if (!account || account.user_id !== user.id) throw notFound('Account');
    if (account.status !== 'active') throw conflict(`Your account is ${account.status}.`);
    const saved = await db.query('INSERT INTO cheque_books (user_id, account_id, leaves) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING RETURNING id', [user.id, accountId, leaves]);
    if (!saved.rowCount) throw conflict('A cheque book is already on the way for this account.');
    await audit(db, user.id, 'cheque_book.requested', account.account_number, { leaves });
    return { id: saved.rows[0].id };
  });
}
export async function decideBook(teller: User, bookId: number, approve: boolean) {
  return inTransaction(async (db) => {
    const book = (await db.query('SELECT * FROM cheque_books WHERE id = $1 FOR UPDATE', [bookId])).rows[0];
    if (!book) throw notFound('Cheque book');
    if (book.status !== 'requested') throw conflict('This request was already decided.');
    await db.query('UPDATE cheque_books SET status = $2, teller_id = $3 WHERE id = $1', [bookId, approve ? 'issued' : 'declined', teller.id]);
    if (approve) await db.query('INSERT INTO cheques (book_id, account_id) SELECT $1, $2 FROM generate_series(1, $3::int)', [bookId, book.account_id, book.leaves]);
    await notify(db, book.user_id, approve ? `Your cheque book with ${book.leaves} leaves is ready at the counter.` : 'Your cheque book request was declined. Please talk to the bank.');
    await audit(db, teller.id, approve ? 'cheque_book.issued' : 'cheque_book.declined', `Book ${bookId}`);
  });
}

/** Positive pay: the customer tells the bank about a cheque, so a changed amount or name is refused. */
export async function tellCheque(user: User, number: number, amount: number, payee: string) {
  return inTransaction(async (db) => {
    await requireUnlocked(db, user.id);
    const done = await db.query(`UPDATE cheques SET told_amount = $3, told_payee = $4, updated_at = now() WHERE number = $1 AND status = 'unused' AND account_id IN (SELECT id FROM accounts WHERE user_id = $2) RETURNING number`, [number, user.id, amount, payee]);
    if (!done.rowCount) throw notFound('Unused cheque');
    await audit(db, user.id, 'cheque.told', `Cheque ${number}`, { amount });
  });
}
export async function stopCheque(user: User, number: number) {
  return inTransaction(async (db) => {
    // Stopping needs no PIN and works under the emergency lock: it only makes the account safer.
    const done = await db.query(`UPDATE cheques SET status = 'stopped', updated_at = now() WHERE number = $1 AND status = 'unused' AND account_id IN (SELECT id FROM accounts WHERE user_id = $2) RETURNING number`, [number, user.id]);
    if (!done.rowCount) throw notFound('Unused cheque');
    await notify(db, user.id, `Cheque ${number} is stopped. Nobody can use it now.`);
    await audit(db, user.id, 'cheque.stopped', `Cheque ${number}`);
  });
}

/** The teller pays a cheque into the account of the person named on it. */
export async function payCheque(teller: User, input: { number: number; amount: number; toAccountNumber: string }) {
  const result = await inTransaction(async (db): Promise<AppError | { transactionId: number }> => {
    const cheque = (await db.query<Cheque>('SELECT * FROM cheques WHERE number = $1 FOR UPDATE', [input.number])).rows[0];
    if (!cheque) throw notFound('Cheque');
    const target = (await db.query(`SELECT a.id, a.status, u.full_name, u.id AS user_id FROM accounts a JOIN users u ON u.id = a.user_id WHERE a.account_number = $1`, [input.toAccountNumber])).rows[0];
    if (!target) throw notFound('Recipient account');
    if (target.id === cheque.account_id) throw conflict('Choose a different account to send to.');
    if (cheque.status !== 'unused') throw conflict(`This cheque is ${cheque.status}.`);
    const accounts = await lockAccounts(db, [cheque.account_id, target.id]);
    const writer = accounts.get(cheque.account_id)!;
    await requireUnlocked(db, writer.user_id!);
    if (writer.status !== 'active') throw conflict(`Account ending ${writer.account_number.slice(-4)} is ${writer.status}.`);
    if (cheque.told_amount === null && input.amount >= rules.positivePayFrom) throw new AppError(422, `The customer must first tell the bank about a cheque of ${taka(rules.positivePayFrom)} or more.`);
    const changed = cheque.told_amount !== null && (cheque.told_amount !== input.amount || !sameName(cheque.told_payee!, target.full_name));
    if (changed) {
      await notify(db, writer.user_id, `Cheque ${cheque.number} was refused. The amount or name is not what you told the bank. Stop the cheque if you do not know why.`);
      await audit(db, teller.id, 'cheque.refused', `Cheque ${cheque.number}`, { amount: input.amount, told: cheque.told_amount });
      return new AppError(422, 'The amount or name is not what the customer told the bank. Do not pay.');
    }
    if (writer.balance < input.amount) {
      await db.query('UPDATE cheques SET returned = returned + 1, updated_at = now() WHERE number = $1', [cheque.number]);
      await notify(db, writer.user_id, `Cheque ${cheque.number} of ${taka(input.amount)} came back because there was not enough balance.`);
      await audit(db, teller.id, 'cheque.returned', `Cheque ${cheque.number}`, { amount: input.amount });
      return new AppError(422, 'There is not enough balance. Give the cheque back.');
    }
    const posted = await post(db, { kind: 'cheque', fromId: writer.id, toId: target.id, amount: input.amount, note: `Cheque ${cheque.number}`, performedBy: teller.id, key: `cheque:${cheque.number}` });
    await db.query(`UPDATE cheques SET status = 'paid', amount = $2, transaction_id = $3, updated_at = now() WHERE number = $1`, [cheque.number, input.amount, posted.id]);
    await notify(db, writer.user_id, `Cheque ${cheque.number} of ${taka(input.amount)} was paid. Balance ${taka(posted.balances.get(writer.id)!)}. Not you? Lock your account now.`);
    await notify(db, target.user_id, `Cheque ${cheque.number} of ${taka(input.amount)} is in your account.`);
    await audit(db, teller.id, 'cheque.paid', `Cheque ${cheque.number}`, { amount: input.amount });
    return { transactionId: posted.id };
  });
  // The warning to the customer is saved first; only then does the teller see the error.
  if (result instanceof AppError) throw result;
  return result;
}
