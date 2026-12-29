import { rules } from '../config';
import { inTransaction, type Db } from '../db';
import { AppError, badRequest, conflict, notFound } from '../errors';
import type { User } from '../middleware';
import { today } from './calendar';
import { cardProducts, checkEligibility, type Product } from './eligibility';
import { bankAccount, post } from './ledger';
import { audit, notify, reference, taka } from './records';
import { requireService, requireUnlocked } from './security';

export type Card = {
  id: number; user_id: number; account_id: number; product: Product; last4: string; status: string; credit_limit: number; annual_rate: number; balance: number;
  unpaid_charges: number; interest_bearing: number; new_cash: number; cash_owed: number; accrued_interest: number; points: number; autopay: string; next_bill_day: string;
};
type Kind = 'purchase' | 'cash' | 'payment' | 'interest' | 'late_fee' | 'refund' | 'points';

export const newNumber = () => String(crypto.getRandomValues(new Uint32Array(1))[0] % 10_000).padStart(4, '0');
export const systemUser = async (db: Db): Promise<number> => (await db.query(`SELECT id FROM users WHERE role = 'system'`)).rows[0].id;

/** Locks one card so two requests cannot use the same limit. Someone else's card looks like it does not exist. */
export async function lockCard(db: Db, cardId: number, userId?: number): Promise<Card> {
  const card = (await db.query<Card>('SELECT * FROM cards WHERE id = $1 AND ($2::int IS NULL OR user_id = $2) FOR UPDATE', [cardId, userId ?? null])).rows[0];
  if (!card) throw notFound('Card');
  return card;
}
function requireActive(card: Card) {
  if (card.status !== 'active') throw conflict(`This card is ${card.status}.`);
}
/** Finds the result of an earlier request with the same key, so a double click counts once. */
async function sameRequest(db: Db, userId: number, key: string, cardId: number, amount: number) {
  const before = (await db.query('SELECT t.id, e.card_id, e.id AS entry_id, abs(e.amount)::bigint AS amount FROM transactions t LEFT JOIN card_entries e ON e.transaction_id = t.id WHERE t.performed_by = $1 AND t.idempotency_key = $2', [userId, key])).rows[0];
  if (before && (before.card_id !== cardId || before.amount !== amount)) throw conflict('This payment key was already used for something else.');
  return before as { entry_id: number } | undefined;
}

/** Writes one line on the card and moves the same amount in the bank's books. */
export async function addEntry(db: Db, card: Card, kind: Kind, amount: number, description: string, by: number, key: string): Promise<number> {
  const cardsBook = await bankAccount(db, 'CARDS');
  const other = {
    purchase: await bankAccount(db, 'MERCHANTS'), refund: await bankAccount(db, 'MERCHANTS'),
    cash: card.account_id, payment: card.account_id,
    interest: await bankAccount(db, 'CARD_INCOME'), late_fee: await bankAccount(db, 'CARD_INCOME'), points: await bankAccount(db, 'CARD_INCOME'),
  }[kind];
  const ledgerKind = ({ purchase: 'card_purchase', cash: 'card_cash', payment: 'card_payment', interest: 'card_charge', late_fee: 'card_charge', refund: 'card_refund', points: 'card_refund' } as const)[kind];
  const owesMore = amount > 0;
  const posted = await post(db, {
    kind: ledgerKind, fromId: owesMore ? cardsBook : other, toId: owesMore ? other : cardsBook, amount: Math.abs(amount), note: `Card ${card.last4} ${description}`.slice(0, 140), performedBy: by, key,
  });
  card.balance += amount;
  await db.query('UPDATE cards SET balance = balance + $2 WHERE id = $1', [card.id, amount]);
  return (await db.query('INSERT INTO card_entries (card_id, kind, amount, description, day, transaction_id) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id',
    [card.id, kind, amount, description, await today(db), posted.id])).rows[0].id;
}

/**
 * Money coming in pays in this order: fees and interest, the old part that costs interest, the rest of the bill, then new cash.
 * New cash comes last, so paying a bill does not also make later cash free.
 */
export async function applyPayment(db: Db, card: Card, amount: number) {
  const bill = (await db.query('SELECT id, greatest(0, total_due - paid) AS unpaid FROM card_bills WHERE card_id = $1 ORDER BY id DESC LIMIT 1', [card.id])).rows[0];
  const old = Math.max(0, card.interest_bearing - card.new_cash);
  const toCharges = Math.min(amount, card.unpaid_charges);
  const toOld = Math.min(amount - toCharges, old);
  const toCash = Math.min(card.new_cash, Math.max(0, amount - Math.max(Number(bill?.unpaid ?? 0), card.unpaid_charges + old)));
  await db.query(
    `UPDATE cards SET unpaid_charges = unpaid_charges - $2, new_cash = new_cash - $4, interest_bearing = interest_bearing - $3 - $4, cash_owed = greatest(0, cash_owed - $3 - $4) WHERE id = $1`,
    [card.id, toCharges, toOld, toCash]);
  if (bill) await db.query('UPDATE card_bills SET paid = paid + $2 WHERE id = $1', [bill.id, amount]);
  await neverMoreThanOwed(db, card.id);
}

/** Interest and the cash limit can only count money that is really owed. */
async function neverMoreThanOwed(db: Db, cardId: number) {
  await db.query(
    `UPDATE cards SET interest_bearing = least(interest_bearing, greatest(0, balance)), new_cash = least(new_cash, greatest(0, balance)), cash_owed = least(cash_owed, greatest(0, balance)) WHERE id = $1`, [cardId]);
}

// ---- Eligibility and application ----
export type Form = { product: Product; birthDate: string; hasEtin: boolean; work: string; monthlyIncome: number; monthlyDebt: number };

export async function eligibilityOf(db: Db, userId: number, form: Form) {
  const known = (await db.query(
    `SELECT EXISTS (SELECT 1 FROM accounts WHERE user_id = $1 AND status = 'active') AS account,
            NOT EXISTS (SELECT 1 FROM card_bills b JOIN cards c ON c.id = b.card_id WHERE c.user_id = $1 AND b.status = 'overdue')
              AND NOT EXISTS (SELECT 1 FROM loan_instalments i JOIN loans l ON l.id = i.loan_id WHERE l.user_id = $1 AND i.was_late) AS clean,
            (SELECT coalesce(sum(credit_limit), 0)::bigint FROM cards WHERE user_id = $1 AND status <> 'closed') AS limits,
            date_part('year', age($2::date, $3::date))::int AS age`, [userId, await today(db), form.birthDate])).rows[0];
  return checkEligibility({ ...form, age: known.age, hasCheckedAccount: known.account, cleanHistory: known.clean, otherCardLimits: known.limits });
}

export async function applyForCard(user: User, form: Form & { accountId: number; limit: number }) {
  return inTransaction(async (db) => {
    await requireService(db, 'cards');
    await requireUnlocked(db, user.id);
    const account = (await db.query(`SELECT 1 FROM accounts WHERE id = $1 AND user_id = $2 AND status = 'active'`, [form.accountId, user.id])).rowCount;
    if (!account) throw notFound('Active account');
    const result = await eligibilityOf(db, user.id, form);
    if (!result.eligible) throw new AppError(422, 'You are not eligible for this card yet. See which rule is not met.');
    if (form.limit > result.maxLimit) throw new AppError(422, `The highest limit for you is ${taka(result.maxLimit)}.`);
    const saved = await db.query(
      `INSERT INTO card_applications (user_id, account_id, product, birth_date, work, monthly_income, monthly_debt, requested_limit)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT DO NOTHING RETURNING id`,
      [user.id, form.accountId, form.product, form.birthDate, form.work, form.monthlyIncome, form.monthlyDebt, form.limit]);
    if (!saved.rowCount) throw conflict('You already have a card application waiting.');
    await audit(db, user.id, 'card.applied', reference('CRD', saved.rows[0].id), { product: form.product, limit: form.limit });
    return saved.rows[0];
  });
}

async function issue(db: Db, application: any, limit: number) {
  const card = (await db.query(
    `INSERT INTO cards (user_id, account_id, product, last4, credit_limit, annual_rate, next_bill_day) VALUES ($1, $2, $3, $4, $5, $6, ($7::date + interval '1 month')::date) RETURNING id, last4`,
    [application.user_id, application.account_id, application.product, newNumber(), limit, cardProducts[application.product as Product].annualRate, await today(db)])).rows[0];
  await db.query(`UPDATE card_applications SET status = 'approved', approved_limit = $2 WHERE id = $1`, [application.id, limit]);
  await notify(db, application.user_id, `Your card ending ${card.last4} is ready. Limit ${taka(limit)}. Activate it before you use it.`);
}

/** Step 1: the card officer. A small limit is approved here; a large one goes to the manager. */
export async function reviewCard(officer: User, id: number, approve: boolean, limit: number, note: string) {
  return inTransaction(async (db) => {
    const application = (await db.query('SELECT * FROM card_applications WHERE id = $1 FOR UPDATE', [id])).rows[0];
    if (!application) throw notFound('Application');
    if (application.status !== 'submitted') throw conflict('This application is not waiting for a review.');
    if (limit > application.requested_limit) throw badRequest('The limit cannot be more than the customer asked for.');
    const needsManager = limit > rules.cardOfficerLimit;
    await db.query('UPDATE card_applications SET status = $2, officer_id = $3, officer_note = $4, approved_limit = $5 WHERE id = $1',
      [id, approve ? 'recommended' : 'declined', officer.id, note, approve ? limit : null]);
    if (approve && !needsManager) await issue(db, application, limit);
    if (!approve) await notify(db, application.user_id, `Card application ${reference('CRD', id)} was declined. Reason: ${note}`);
    await audit(db, officer.id, approve ? (needsManager ? 'card.recommended' : 'card.approved') : 'card.declined', reference('CRD', id), { limit, note });
  });
}
/** Step 2, only for large limits: the manager. */
export async function decideCard(manager: User, id: number, approve: boolean) {
  return inTransaction(async (db) => {
    const application = (await db.query('SELECT * FROM card_applications WHERE id = $1 FOR UPDATE', [id])).rows[0];
    if (!application) throw notFound('Application');
    if (application.status !== 'recommended') throw conflict('This application is not waiting for a decision.');
    if (application.officer_id === manager.id) throw new AppError(403, 'A different person must approve this card.');
    await db.query('UPDATE card_applications SET manager_id = $2, status = $3 WHERE id = $1', [id, manager.id, approve ? 'recommended' : 'declined']);
    if (approve) await issue(db, application, application.approved_limit);
    else await notify(db, application.user_id, `Card application ${reference('CRD', id)} was declined.`);
    await audit(db, manager.id, approve ? 'card.approved' : 'card.declined', reference('CRD', id));
  });
}

// ---- Using the card ----
export const shops = ['Bogura Doi Ghar', 'Rajshahi Silk House', 'Rangpur Shataranji Shop', 'Dinajpur Book Centre', 'Naogaon Super Shop', 'Unknown Online Shop'] as const;

/** In a real bank this message comes from the shop's card machine. Here a demo button sends it. */
export async function buy(user: User, cardId: number, shop: string, amount: number, key: string) {
  return inTransaction(async (db) => {
    await requireUnlocked(db, user.id);
    const card = await lockCard(db, cardId, user.id);
    const before = await sameRequest(db, user.id, key, cardId, amount);
    if (before) return { id: before.entry_id };
    await requireService(db, 'cards');
    requireActive(card);
    if (card.balance + amount > card.credit_limit) throw new AppError(422, `Not enough limit. You can use ${taka(card.credit_limit - card.balance)}.`);
    const id = await addEntry(db, card, 'purchase', amount, shop, user.id, key);
    await db.query('UPDATE cards SET points = points + $2 WHERE id = $1', [cardId, Math.floor(amount / 100_00)]);
    await notify(db, user.id, `Card ending ${card.last4}: ${taka(amount)} at ${shop}. Not you? Lock the card now.`);
    return { id };
  });
}

/** Cash from the card goes to the customer's own account. It costs interest from the first day. */
export async function takeCash(user: User, cardId: number, amount: number, key: string) {
  return inTransaction(async (db) => {
    await requireUnlocked(db, user.id);
    const card = await lockCard(db, cardId, user.id);
    if (await sameRequest(db, user.id, key, cardId, amount)) return;
    await requireService(db, 'cards');
    requireActive(card);
    const cashLimit = Math.floor(card.credit_limit / 2);
    if (card.cash_owed + amount > cashLimit) throw new AppError(422, `Cash can be up to half of your limit. You can take ${taka(Math.max(0, cashLimit - card.cash_owed))}.`);
    if (card.balance + amount > card.credit_limit) throw new AppError(422, `Not enough limit. You can use ${taka(card.credit_limit - card.balance)}.`);
    await addEntry(db, card, 'cash', amount, 'Cash advance', user.id, key);
    await db.query('UPDATE cards SET interest_bearing = interest_bearing + $2, new_cash = new_cash + $2, cash_owed = cash_owed + $2 WHERE id = $1', [cardId, amount]);
    await neverMoreThanOwed(db, cardId);
    await notify(db, user.id, `Card ending ${card.last4}: cash advance of ${taka(amount)} is in your account. Interest counts every day until you pay it back.`);
  });
}

export async function payCard(user: User, cardId: number, amount: number, key: string) {
  return inTransaction(async (db) => {
    await requireUnlocked(db, user.id);
    const card = await lockCard(db, cardId, user.id);
    if (await sameRequest(db, user.id, key, cardId, amount)) return;
    // The central bank lets a card hold extra money of up to 10% of its limit.
    const most = card.balance + Math.floor(card.credit_limit / 10);
    if (amount > most) throw new AppError(422, `You can pay up to ${taka(Math.max(0, most))} now.`);
    await addEntry(db, card, 'payment', -amount, 'Payment, thank you', user.id, key);
    await applyPayment(db, card, amount);
    await notify(db, user.id, `Card ending ${card.last4}: payment of ${taka(amount)} received.`);
  });
}

export async function changeCard(user: User, cardId: number, action: 'activate' | 'lock' | 'unlock' | 'lost' | 'close') {
  return inTransaction(async (db) => {
    const card = await lockCard(db, cardId, user.id);
    const from = { activate: ['inactive'], lock: ['active'], unlock: ['locked'], lost: ['active', 'locked', 'inactive'], close: ['active', 'locked', 'inactive'] }[action];
    if (!from.includes(card.status)) throw conflict(`This card is ${card.status}.`);
    if (action === 'unlock') await requireUnlocked(db, user.id);
    if (action === 'close') {
      const open = await db.query('SELECT 1 FROM card_instalments WHERE card_id = $1 AND not_billed > 0', [cardId]);
      if (card.balance !== 0 || Number(card.accrued_interest) >= 1 || open.rowCount) throw conflict('Pay the card to exactly zero before you close it.');
    }
    if (action === 'lost') {
      // The old number stops working in this same moment. The new card has a new number and must be activated.
      const last4 = newNumber();
      await db.query(`UPDATE cards SET last4 = $2, status = 'inactive' WHERE id = $1`, [cardId, last4]);
      await notify(db, user.id, `The card ending ${card.last4} is blocked for good. Your new card ends ${last4}. The bank covers anything charged to the old card from now on.`);
    } else {
      await db.query('UPDATE cards SET status = $2 WHERE id = $1', [cardId, { activate: 'active', lock: 'locked', unlock: 'active', close: 'closed' }[action]]);
    }
    await audit(db, user.id, `card.${action}`, `card ${cardId}`, { last4: card.last4 });
  });
}

/** Turns one purchase into equal monthly parts with no interest. Only the monthly part is on each bill. */
export async function startInstalments(user: User, cardId: number, entryId: number, months: number) {
  return inTransaction(async (db) => {
    const card = await lockCard(db, cardId, user.id);
    requireActive(card);
    const entry = (await db.query(`SELECT * FROM card_entries WHERE id = $1 AND card_id = $2 AND kind = 'purchase'`, [entryId, cardId])).rows[0];
    if (!entry) throw notFound('Purchase');
    if (entry.bill_id) throw conflict('This purchase is already on a bill.');
    if (entry.amount < 3_000_00) throw new AppError(422, `Instalments start from ${taka(3_000_00)}.`);
    if ((await db.query(`SELECT 1 FROM card_disputes WHERE entry_id = $1 AND status <> 'rejected'`, [entryId])).rowCount) throw conflict('You reported this purchase as wrong.');
    const saved = await db.query('INSERT INTO card_instalments (card_id, entry_id, principal, months, monthly, not_billed) VALUES ($1, $2, $3, $4, $5, $3) ON CONFLICT DO NOTHING RETURNING monthly',
      [cardId, entryId, entry.amount, months, Math.ceil(entry.amount / months)]);
    if (!saved.rowCount) throw conflict('This purchase is already in instalments.');
    await audit(db, user.id, 'card.instalments', `card ${cardId}`, { entryId, months });
  });
}

export async function usePoints(user: User, cardId: number, key: string) {
  return inTransaction(async (db) => {
    const card = await lockCard(db, cardId, user.id);
    const blocks = Math.floor(card.points / 100);
    if (!blocks) throw new AppError(422, 'You need at least 100 points.');
    const value = blocks * 25_00; // 100 points = 25 taka
    if (value > card.balance) throw new AppError(422, 'Points can only pay for what you owe on the card.');
    await db.query('UPDATE cards SET points = points - $2 WHERE id = $1', [cardId, blocks * 100]);
    await addEntry(db, card, 'points', -value, `${blocks * 100} points used`, user.id, key);
    await applyPayment(db, card, value);
  });
}

// ---- Wrong charges ----
export async function openDispute(user: User, cardId: number, entryId: number, reason: string) {
  return inTransaction(async (db) => {
    await lockCard(db, cardId, user.id);
    const entry = (await db.query(`SELECT * FROM card_entries WHERE id = $1 AND card_id = $2 AND kind = 'purchase'`, [entryId, cardId])).rows[0];
    if (!entry) throw notFound('Purchase');
    const saved = await db.query(`INSERT INTO card_disputes (entry_id, reason, answer_by) VALUES ($1, $2, $3::date + 30) ON CONFLICT DO NOTHING RETURNING id`, [entryId, reason, await today(db)]);
    if (!saved.rowCount) throw conflict('You already reported this purchase.');
    await notify(db, user.id, `We are checking your report ${reference('DSP', saved.rows[0].id)}. You get an answer within 30 days.`);
    await audit(db, user.id, 'dispute.opened', reference('DSP', saved.rows[0].id), { amount: entry.amount });
  });
}

export async function decideDispute(officer: User, disputeId: number, accept: boolean, answer: string) {
  return inTransaction(async (db) => {
    const found = (await db.query('SELECT e.card_id FROM card_disputes d JOIN card_entries e ON e.id = d.entry_id WHERE d.id = $1', [disputeId])).rows[0];
    if (!found) throw notFound('Report');
    const card = await lockCard(db, found.card_id);
    const dispute = (await db.query('SELECT d.*, e.amount, e.description, e.bill_id, coalesce(i.not_billed, 0) AS not_billed FROM card_disputes d JOIN card_entries e ON e.id = d.entry_id LEFT JOIN card_instalments i ON i.entry_id = e.id WHERE d.id = $1', [disputeId])).rows[0];
    if (dispute.status !== 'open') throw conflict('This report was already answered.');
    await db.query('UPDATE card_disputes SET status = $2, answer = $3, officer_id = $4 WHERE id = $1', [disputeId, accept ? 'accepted' : 'rejected', answer, officer.id]);
    if (accept) {
      // Only the part that was already on a bill counts as paying a bill.
      const billed = dispute.bill_id ? dispute.amount - dispute.not_billed : 0;
      await db.query('UPDATE card_instalments SET not_billed = 0 WHERE entry_id = $1', [dispute.entry_id]);
      await addEntry(db, card, 'refund', -dispute.amount, `Refund: ${dispute.description}`, officer.id, `dispute:${disputeId}`);
      if (billed > 0) await applyPayment(db, card, billed);
      else await neverMoreThanOwed(db, card.id);
    }
    await notify(db, card.user_id, `${reference('DSP', disputeId)}: ${accept ? `${taka(dispute.amount)} is back on your card` : 'the charge stays'}. ${answer}`);
    await audit(db, officer.id, accept ? 'dispute.accepted' : 'dispute.rejected', reference('DSP', disputeId), { answer });
  });
}
