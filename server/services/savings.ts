import { rules } from '../config';
import { inTransaction, type Db } from '../db';
import { AppError, conflict, notFound } from '../errors';
import type { User } from '../middleware';
import { today } from './calendar';
import { systemUser } from './cards';
import { addMonths, attempt } from './daily';
import { bankAccount, lockAccounts, post } from './ledger';
import { audit, notify, reference, taka } from './records';
import { requireService, requireUnlocked } from './security';

export type Kind = 'dps' | 'fdr';
type Plan = {
  id: number; user_id: number; account_id: number; kind: Kind; amount: number; months: number; annual_rate: number; held: number; months_paid: number;
  missed_in_row: number; start_day: string; steps: number; next_day: string; auto_renew: boolean; renewals: number; status: string;
};
const nameOf = (plan: { id: number; kind: Kind }) => `${plan.kind.toUpperCase()} ${reference('PLN', plan.id)}`;

/**
 * Simple interest, so a customer can check it by hand.
 * FDR: the whole amount for all months. DPS: the first instalment earns for all months, the last one for one month.
 */
export const interestFor = (kind: Kind, amount: number, months: number, rate: number) =>
  Math.round((amount * rate * (kind === 'fdr' ? months : (months * (months + 1)) / 2)) / 1200);
export const taxOn = (interest: number, hasProof: boolean) => Math.round((interest * (hasProof ? rules.taxWithProof : rules.taxWithoutProof)) / 100);
export const exciseDutyFor = (highest: number) => rules.exciseDuty.find(([upTo]) => highest <= upTo)![1];
const rateOf = (kind: Kind, months: number) => (kind === 'dps' ? rules.dpsRate : rules.fdrRates[months]);

const hasProof = async (db: Db, userId: number): Promise<boolean> => (await db.query('SELECT tax_return_number IS NOT NULL AS yes FROM users WHERE id = $1', [userId])).rows[0].yes;

/** What the customer gets at the end, shown before they decide. */
export async function quote(db: Db, userId: number, kind: Kind, amount: number, months: number) {
  const rate = rateOf(kind, months);
  const interest = interestFor(kind, amount, months, rate);
  const tax = taxOn(interest, await hasProof(db, userId));
  const paidIn = kind === 'dps' ? amount * months : amount;
  return { rate, paidIn, interest, tax, atEnd: paidIn + interest - tax };
}

async function payIn(db: Db, plan: Plan, by: number) {
  await post(db, { kind: 'plan_deposit', fromId: plan.account_id, toId: await bankAccount(db, 'PLANS'), amount: plan.amount, note: nameOf(plan), performedBy: by, key: `plan:${plan.id}:in:${plan.months_paid + 1}` });
  await db.query('UPDATE savings_plans SET held = held + $2, months_paid = months_paid + 1, missed_in_row = 0 WHERE id = $1', [plan.id, plan.amount]);
}

export async function openPlan(user: Pick<User, 'id'>, input: { kind: Kind; accountId: number; amount: number; months: number; autoRenew: boolean }, key: string) {
  return inTransaction(async (db) => {
    await requireUnlocked(db, user.id);
    const account = (await lockAccounts(db, [input.accountId])).get(input.accountId);
    if (!account || account.user_id !== user.id) throw notFound('Account');
    const before = (await db.query('SELECT id, kind, amount, months FROM savings_plans WHERE user_id = $1 AND idempotency_key = $2', [user.id, key])).rows[0];
    if (before) {
      if (before.kind !== input.kind || before.amount !== input.amount || before.months !== input.months) throw conflict('This payment key was already used for something else.');
      return before as { id: number };
    }
    await requireService(db, 'savings_plans');
    const [min, max] = input.kind === 'dps' ? [rules.dpsMin, rules.dpsMax] : [rules.fdrMin, rules.fdrMax];
    if (input.amount < min || input.amount > max) throw new AppError(422, `Choose an amount from ${taka(min)} to ${taka(max)}.`);
    const day = await today(db);
    const plan = (await db.query<Plan>(
      `INSERT INTO savings_plans (user_id, account_id, kind, amount, months, annual_rate, start_day, next_day, auto_renew, idempotency_key) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING *`,
      [user.id, account.id, input.kind, input.amount, input.months, rateOf(input.kind, input.months), day, addMonths(day, input.kind === 'dps' ? 1 : input.months), input.kind === 'fdr' && input.autoRenew, key])).rows[0];
    await payIn(db, plan, user.id);
    await notify(db, user.id, `Your ${nameOf(plan)} has started with ${taka(plan.amount)}.`);
    await audit(db, user.id, 'plan.opened', reference('PLN', plan.id), { kind: plan.kind, amount: plan.amount, months: plan.months });
    return { id: plan.id };
  });
}

/** Gives the money back with interest, and cuts tax only from the interest. */
async function payOut(db: Db, plan: Plan, interest: number, status: 'matured' | 'closed') {
  const by = await systemUser(db);
  const round = `${plan.id}:${plan.renewals}`;
  await post(db, { kind: 'plan_payout', fromId: await bankAccount(db, 'PLANS'), toId: plan.account_id, amount: plan.held, note: nameOf(plan), performedBy: by, key: `plan:${round}:out` });
  const tax = taxOn(interest, await hasProof(db, plan.user_id));
  if (interest > 0) await post(db, { kind: 'interest', fromId: await bankAccount(db, 'INTEREST'), toId: plan.account_id, amount: interest, note: `Interest ${nameOf(plan)}`, performedBy: by, key: `plan:${round}:interest` });
  if (tax > 0) await post(db, { kind: 'tax', fromId: plan.account_id, toId: await bankAccount(db, 'TAX'), amount: tax, note: `Tax on interest ${nameOf(plan)}`, performedBy: by, key: `plan:${round}:tax` });
  await db.query('UPDATE savings_plans SET status = $2, held = 0, interest_paid = interest_paid + $3, tax_cut = tax_cut + $4 WHERE id = $1', [plan.id, status, interest, tax]);
  await notify(db, plan.user_id, `Your ${nameOf(plan)} has ended. ${taka(plan.held + interest - tax)} is in your account: ${taka(plan.held)} saved, ${taka(interest)} interest, ${taka(tax)} tax.`);
}

/** A plan closed early earns the lower rate, and only for full months. */
async function closeEarly(db: Db, plan: Plan, day: string) {
  let full = 0;
  while (addMonths(plan.start_day, full + 1) <= day) full++;
  const months = plan.kind === 'dps' ? Math.min(full, plan.months_paid) : full;
  await payOut(db, plan, interestFor(plan.kind, plan.amount, months, rules.earlyRate), 'closed');
}
export async function closePlan(user: User, planId: number) {
  return inTransaction(async (db) => {
    await requireUnlocked(db, user.id);
    const plan = (await db.query<Plan>('SELECT * FROM savings_plans WHERE id = $1 AND user_id = $2 FOR UPDATE', [planId, user.id])).rows[0];
    if (!plan) throw notFound('Plan');
    if (plan.status !== 'active') throw conflict('This plan has already ended.');
    await closeEarly(db, plan, await today(db));
    await audit(db, user.id, 'plan.closed_early', reference('PLN', plan.id));
  });
}

async function workOn(db: Db, plan: Plan, day: string) {
  if (plan.kind === 'fdr') {
    const interest = interestFor('fdr', plan.held, plan.months, Number(plan.annual_rate));
    const stopped = await attempt(db, async () => {
      await payOut(db, plan, interest, 'matured');
      if (!plan.auto_renew) return;
      // The same amount starts again. The interest stays in the account.
      await post(db, { kind: 'plan_deposit', fromId: plan.account_id, toId: await bankAccount(db, 'PLANS'), amount: plan.amount, note: nameOf(plan), performedBy: await systemUser(db), key: `plan:${plan.id}:renew:${plan.renewals + 1}` });
      await db.query(`UPDATE savings_plans SET status = 'active', held = $2, renewals = renewals + 1, start_day = $3, next_day = $4, annual_rate = $5 WHERE id = $1`, [plan.id, plan.amount, day, addMonths(day, plan.months), rateOf('fdr', plan.months)]);
      await notify(db, plan.user_id, `Your ${nameOf(plan)} started again for ${plan.months} months.`);
    });
    if (stopped) await db.query('UPDATE savings_plans SET next_day = next_day + 1 WHERE id = $1', [plan.id]); // a frozen account: try again tomorrow
    return;
  }
  if (plan.months_paid >= plan.months) {
    const stopped = await attempt(db, () => payOut(db, plan, interestFor('dps', plan.amount, plan.months, Number(plan.annual_rate)), 'matured'));
    if (stopped) await db.query('UPDATE savings_plans SET next_day = next_day + 1 WHERE id = $1', [plan.id]);
    return;
  }
  const missed = await attempt(db, async () => payIn(db, plan, await systemUser(db)));
  await db.query('UPDATE savings_plans SET steps = steps + 1, next_day = $2 WHERE id = $1', [plan.id, addMonths(plan.start_day, plan.steps + 1)]);
  if (!missed) return;
  await db.query('UPDATE savings_plans SET missed_in_row = missed_in_row + 1 WHERE id = $1', [plan.id]);
  if (plan.missed_in_row + 1 < rules.dpsMissedMax) await notify(db, plan.user_id, `${nameOf(plan)}: ${taka(plan.amount)} could not be taken on ${day}. Keep enough balance next month. The plan ends one month later.`);
  else await attempt(db, () => closeEarly(db, plan, day));
}

/** Savings accounts: interest is counted each day, and paid with tax cut on 30 June and 31 December. Excise duty is once a year. */
async function accountInterest(db: Db, day: string) {
  await db.query(`UPDATE accounts SET accrued_interest = accrued_interest + balance * $1::numeric / 36500 WHERE type = 'savings' AND status = 'active' AND balance > 0`, [rules.savingsRate]);
  if (!day.endsWith('-06-30') && !day.endsWith('-12-31')) return;
  const by = await systemUser(db);
  const [interestBook, taxBook] = [await bankAccount(db, 'INTEREST'), await bankAccount(db, 'TAX')];
  for (const a of (await db.query(`SELECT id, user_id, floor(accrued_interest)::bigint AS interest FROM accounts WHERE type = 'savings' AND status = 'active' AND accrued_interest >= 1 ORDER BY id`)).rows) {
    const tax = taxOn(a.interest, await hasProof(db, a.user_id));
    await post(db, { kind: 'interest', fromId: interestBook, toId: a.id, amount: a.interest, note: 'Savings interest', performedBy: by, key: `savings:${a.id}:${day}` });
    if (tax > 0) await post(db, { kind: 'tax', fromId: a.id, toId: taxBook, amount: tax, note: 'Tax on interest', performedBy: by, key: `savingstax:${a.id}:${day}` });
    await db.query('UPDATE accounts SET accrued_interest = accrued_interest - $2 WHERE id = $1', [a.id, a.interest]);
    await notify(db, a.user_id, `Savings interest of ${taka(a.interest)} was added. Tax cut: ${taka(tax)}.`);
  }
  if (!day.endsWith('-12-31')) return;
  for (const a of (await db.query(`SELECT id, user_id, balance, year_high FROM accounts WHERE type <> 'internal' AND status = 'active' ORDER BY id`)).rows) {
    const duty = Math.min(exciseDutyFor(a.year_high), a.balance);
    if (duty > 0) {
      await post(db, { kind: 'excise_duty', fromId: a.id, toId: taxBook, amount: duty, note: `Excise duty ${day.slice(0, 4)}`, performedBy: by, key: `excise:${a.id}:${day}` });
      await notify(db, a.user_id, `Yearly excise duty of ${taka(duty)} was cut for the government. Your highest balance was ${taka(a.year_high)}.`);
    }
  }
  await db.query('UPDATE accounts SET year_high = balance');
}

export async function runSavingsDay(db: Db, day: string) {
  await accountInterest(db, day);
  for (const plan of (await db.query<Plan>(`SELECT * FROM savings_plans WHERE status = 'active' AND next_day <= $1 ORDER BY id FOR UPDATE`, [day])).rows) await workOn(db, plan, day);
}
