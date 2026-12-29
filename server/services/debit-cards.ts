import { rules } from '../config';
import { inTransaction } from '../db';
import { AppError, conflict, notFound } from '../errors';
import type { User } from '../middleware';
import { today } from './calendar';
import { newNumber } from './cards';
import { bankAccount, lockAccounts, post } from './ledger';
import { audit, notify, taka } from './records';
import { requireService, requireUnlocked } from './security';

export type Place = 'atm' | 'shop' | 'online';
type DebitCard = { id: number; user_id: number; account_id: number; last4: string; status: string; atm_on: boolean; shop_on: boolean; online_on: boolean };

export async function requestDebitCard(user: Pick<User, 'id'>, accountId: number) {
  return inTransaction(async (db) => {
    await requireService(db, 'debit_cards');
    const account = (await lockAccounts(db, [accountId])).get(accountId);
    if (!account || account.user_id !== user.id) throw notFound('Account');
    if (account.status !== 'active') throw conflict(`Your account is ${account.status}.`);
    if ((await db.query(`SELECT 1 FROM debit_cards WHERE account_id = $1 AND status NOT IN ('declined','closed')`, [accountId])).rowCount) throw conflict('This account already has a debit card.');
    const id: number = (await db.query('INSERT INTO debit_cards (user_id, account_id) VALUES ($1, $2) RETURNING id', [user.id, accountId])).rows[0].id;
    await audit(db, user.id, 'debit_card.requested', `Card ${id}`);
    return { id };
  });
}
export async function issueDebitCard(officer: Pick<User, 'id'>, cardId: number, approve: boolean) {
  return inTransaction(async (db) => {
    const card = (await db.query('SELECT * FROM debit_cards WHERE id = $1 FOR UPDATE', [cardId])).rows[0];
    if (!card) throw notFound('Card');
    if (card.status !== 'requested') throw conflict('This request was already decided.');
    const last4 = approve ? newNumber() : null;
    await db.query('UPDATE debit_cards SET status = $2, last4 = $3, officer_id = $4 WHERE id = $1', [cardId, approve ? 'inactive' : 'declined', last4, officer.id]);
    await notify(db, card.user_id, approve ? `Your debit card ending ${last4} is ready. Activate it before you use it.` : 'Your debit card request was declined. Please talk to the bank.');
    await audit(db, officer.id, approve ? 'debit_card.issued' : 'debit_card.declined', `Card ${cardId}`);
  });
}

export async function changeDebitCard(user: User, cardId: number, action: 'activate' | 'lock' | 'unlock' | 'lost') {
  return inTransaction(async (db) => {
    const card = (await db.query<DebitCard>('SELECT * FROM debit_cards WHERE id = $1 AND user_id = $2 FOR UPDATE', [cardId, user.id])).rows[0];
    if (!card) throw notFound('Card');
    const from = { activate: ['inactive'], lock: ['active'], unlock: ['locked'], lost: ['active', 'locked', 'inactive'] }[action];
    if (!from.includes(card.status)) throw conflict(`This card is ${card.status}.`);
    if (action === 'activate' || action === 'unlock') await requireUnlocked(db, user.id);
    if (action === 'lost') {
      const last4 = newNumber();
      await db.query(`UPDATE debit_cards SET last4 = $2, status = 'inactive' WHERE id = $1`, [cardId, last4]);
      await notify(db, user.id, `The debit card ending ${card.last4} is blocked for good. Your new card ends ${last4}.`);
    } else await db.query('UPDATE debit_cards SET status = $2 WHERE id = $1', [cardId, action === 'lock' ? 'locked' : 'active']);
    await audit(db, user.id, `debit_card.${action}`, `Card ending ${card.last4}`);
  });
}

/** Demo only. In a real bank the cash machine or the shop sends this message. */
export async function useDebitCard(user: Pick<User, 'id'>, cardId: number, place: Place, name: string, amount: number, key: string) {
  return inTransaction(async (db) => {
    await requireUnlocked(db, user.id);
    const card = (await db.query<DebitCard>('SELECT * FROM debit_cards WHERE id = $1 AND user_id = $2 FOR UPDATE', [cardId, user.id])).rows[0];
    if (!card) throw notFound('Card');
    const before = (await db.query('SELECT place, amount FROM debit_uses WHERE card_id = $1 AND idempotency_key = $2', [cardId, key])).rows[0];
    if (before) {
      if (before.place !== place || before.amount !== amount) throw conflict('This payment key was already used for something else.');
      return;
    }
    await requireService(db, 'debit_cards');
    if (card.status !== 'active') throw conflict(`This card is ${card.status}.`);
    if (!card[`${place}_on`]) throw new AppError(422, 'This kind of use is switched off for your card.');
    if (place === 'atm' && amount % 500_00) throw new AppError(422, 'A cash machine gives notes of 500 taka.');
    const day = await today(db);
    const limit = place === 'atm' ? rules.debitAtmDaily : rules.debitShopDaily;
    const used = (await db.query(`SELECT coalesce(sum(amount), 0)::bigint AS total FROM debit_uses WHERE card_id = $1 AND day = $2 AND (place = 'atm') = $3`, [cardId, day, place === 'atm'])).rows[0].total;
    if (used + amount > limit) throw new AppError(422, `The daily limit is ${taka(limit)}. You can use ${taka(Math.max(0, limit - used))} more today.`);
    const posted = await post(db, { kind: place === 'atm' ? 'debit_atm' : 'debit_shop', fromId: card.account_id, toId: await bankAccount(db, place === 'atm' ? 'CASH' : 'MERCHANTS'), amount, note: name, performedBy: user.id, key: `debit:${cardId}:${key}` });
    await db.query('INSERT INTO debit_uses (card_id, place, name, amount, day, idempotency_key, transaction_id) VALUES ($1, $2, $3, $4, $5, $6, $7)', [cardId, place, name, amount, day, key, posted.id]);
    await notify(db, user.id, `Debit card ending ${card.last4}: ${taka(amount)} at ${name}. Balance ${taka(posted.balances.get(card.account_id)!)}. Not you? Lock the card now.`);
  });
}
