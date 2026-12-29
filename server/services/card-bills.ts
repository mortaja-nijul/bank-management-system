import { rules } from '../config';
import type { Db } from '../db';
import { AppError } from '../errors';
import { addEntry, applyPayment, lockCard, systemUser, type Card } from './cards';
import { notify, taka } from './records';

/** Bills are not due on a Friday or Saturday; the date moves to Sunday. */
export function dueDay(billDay: string): string {
  const day = new Date(`${billDay}T00:00:00Z`);
  day.setUTCDate(day.getUTCDate() + rules.cardDueDays);
  while ([5, 6].includes(day.getUTCDay())) day.setUTCDate(day.getUTCDate() + 1);
  return day.toISOString().slice(0, 10);
}

/** 5% of the bill, at least Tk 500, plus all fees and interest. Never more than the bill. */
export const minimumDue = (total: number, charges: number) =>
  total <= 0 ? 0 : Math.min(total, Math.max(rules.cardMinimumDue, Math.ceil(((total - charges) * rules.cardMinimumPercent) / 100)) + charges);

async function autoPay(db: Db, card: Card, bill: any, day: string) {
  const wanted = (card.autopay === 'full' ? bill.total_due : bill.minimum_due) - bill.paid;
  if (wanted <= 0) return;
  // A savepoint lets one failed payment be undone without losing the rest of the day's work.
  await db.query('SAVEPOINT autopay');
  try {
    await addEntry(db, card, 'payment', -wanted, 'Automatic payment', await systemUser(db), `autopay:${bill.id}`);
    await applyPayment(db, card, wanted);
    await notify(db, card.user_id, `Card ending ${card.last4}: automatic payment of ${taka(wanted)} is done.`);
  } catch (error) {
    if (!(error instanceof AppError)) throw error;
    await db.query('ROLLBACK TO SAVEPOINT autopay');
    await notify(db, card.user_id, `Card ending ${card.last4}: automatic payment of ${taka(wanted)} failed on ${day}. Please pay today.`);
  }
}

/** The day after the due day: was the bill paid? */
async function judge(db: Db, card: Card, bill: any) {
  const left = bill.total_due - bill.paid;
  const status = left <= 0 ? 'paid' : bill.paid >= bill.minimum_due ? 'part_paid' : 'overdue';
  await db.query('UPDATE card_bills SET status = $2 WHERE id = $1', [bill.id, status]);
  if (left <= 0) return;
  // From today only the unpaid part costs interest, without the fees and interest inside it.
  await db.query('UPDATE cards SET interest_bearing = greatest(0, $2::bigint - unpaid_charges) + least(new_cash, interest_bearing) WHERE id = $1', [card.id, left]);
  if (status === 'overdue') {
    await addEntry(db, card, 'late_fee', rules.cardLateFee, 'Late payment fee', await systemUser(db), `latefee:${bill.id}`);
    await db.query('UPDATE cards SET unpaid_charges = unpaid_charges + $2 WHERE id = $1', [card.id, rules.cardLateFee]);
    await notify(db, card.user_id, `Card ending ${card.last4}: the minimum was not paid. A late fee of ${taka(rules.cardLateFee)} was added. This also counts in your credit history.`);
  }
}

async function makeBill(db: Db, cardId: number, day: string) {
  let card = await lockCard(db, cardId);
  const interest = Math.round(Number(card.accrued_interest));
  if (interest > 0) {
    await addEntry(db, card, 'interest', interest, 'Interest on the unpaid part', await systemUser(db), `interest:${cardId}:${day}`);
    await db.query('UPDATE cards SET unpaid_charges = unpaid_charges + $2 WHERE id = $1', [cardId, interest]);
  }
  await db.query('UPDATE card_instalments SET not_billed = greatest(0, not_billed - monthly) WHERE card_id = $1', [cardId]);
  card = await lockCard(db, cardId);
  const later = (await db.query('SELECT coalesce(sum(not_billed), 0)::bigint AS amount FROM card_instalments WHERE card_id = $1', [cardId])).rows[0].amount;
  const sums = (await db.query(
    `SELECT count(*)::int AS lines, coalesce(sum(amount) FILTER (WHERE kind IN ('purchase','cash')), 0)::bigint AS spent, coalesce(-sum(amount) FILTER (WHERE amount < 0), 0)::bigint AS paid,
            coalesce(sum(amount) FILTER (WHERE kind IN ('interest','late_fee')), 0)::bigint AS charges FROM card_entries WHERE card_id = $1 AND bill_id IS NULL`, [cardId])).rows[0];
  await db.query(`UPDATE cards SET next_bill_day = ($2::date + interval '1 month')::date, accrued_interest = 0, new_cash = 0 WHERE id = $1`, [cardId, day]);
  const total = Math.max(0, card.balance - later);
  if (!total && !sums.lines) return; // nothing happened, so no bill
  const due = dueDay(day);
  const bill = (await db.query(
    `INSERT INTO card_bills (card_id, bill_day, due_day, opening, spent, paid_before, charges, total_due, minimum_due, status) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
    [cardId, day, due, card.balance - sums.spent - sums.charges + sums.paid, sums.spent, sums.paid, sums.charges, total, minimumDue(total, Math.min(total, card.unpaid_charges)), total ? 'open' : 'paid'])).rows[0];
  await db.query('UPDATE card_entries SET bill_id = $2 WHERE card_id = $1 AND bill_id IS NULL', [cardId, bill.id]);
  if (total) await notify(db, card.user_id, `Card ending ${card.last4}: your bill is ${taka(total)}. Pay it all by ${due} and there is no interest.`);
}

/** All card work for one day. */
export async function runCardDay(db: Db, day: string) {
  const yesterday = (await db.query(`SELECT ($1::date - 1)::text AS day`, [day])).rows[0].day;
  for (const bill of (await db.query(`SELECT * FROM card_bills WHERE status = 'open' AND due_day IN ($1::date, $1::date + 3, $2::date) ORDER BY id`, [day, yesterday])).rows) {
    const card = await lockCard(db, bill.card_id);
    if (bill.due_day === yesterday) await judge(db, card, bill);
    else if (bill.due_day === day && card.autopay !== 'off') await autoPay(db, card, bill, day);
    else if (bill.due_day !== day && bill.paid < bill.total_due) await notify(db, card.user_id, `Card ending ${card.last4}: ${taka(bill.total_due - bill.paid)} is due in 3 days, on ${bill.due_day}.`);
  }
  // One day of interest on the part that costs interest.
  await db.query('UPDATE cards SET accrued_interest = accrued_interest + interest_bearing * annual_rate / 36500.0 WHERE interest_bearing > 0');
  for (const { id } of (await db.query(`SELECT id FROM cards WHERE next_bill_day = $1 AND status <> 'closed' ORDER BY id`, [day])).rows) await makeBill(db, id, day);
}
