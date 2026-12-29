import { rules } from '../config';
import { inTransaction, type Db } from '../db';
import { AppError, badRequest, conflict, notFound } from '../errors';
import type { User } from '../middleware';
import { today } from './calendar';
import { systemUser } from './cards';
import { attempt, isWeekend, nextWorkingDay } from './daily';
import { bankAccount, lockAccounts, post } from './ledger';
import { makeQr } from './qr';
import { audit, notify, reference, taka } from './records';
import { requireService, requireUnlocked } from './security';

export const billers = ['Electricity', 'Gas', 'Water', 'Internet', 'Education fee'] as const;
/** Made-up banks named after rivers, so nobody thinks that real money moves. */
export const otherBanks = ['Karatoa Bank', 'Mohananda Bank', 'Dharla Bank'] as const;
const qrShops = [{ id: 'BNB1001', name: 'Bogura Doi Ghar', city: 'Bogura' }, { id: 'BNB1002', name: 'Rajshahi Mango House', city: 'Rajshahi' }];
export const sampleQrs = [{ label: 'Bogura Doi Ghar', code: makeQr(qrShops[0]) }, { label: 'Rajshahi Mango House', code: makeQr(qrShops[1], '1250.00') }];

export type PaymentKind = 'bill' | 'recharge' | 'wallet' | 'bank' | 'qr';
export type Network = 'npsb' | 'beftn' | 'rtgs';
export type PaymentInput = { accountId: number; kind: PaymentKind; name: string; number: string; amount: number; network?: Network; note: string };
type Payment = { id: number; user_id: number; account_id: number; kind: PaymentKind; network: Network | null; name: string; number: string; amount: number; fee: number; note: string; status: string; ready_day: string | null };

export const feeFor = (input: { kind: PaymentKind; network?: Network | null }) => (input.kind !== 'bank' ? 0 : input.network === 'npsb' ? rules.npsbFee : input.network === 'rtgs' ? rules.rtgsFee : 0);
const hidden = (number: string) => `...${number.slice(-4)}`;

function checkLimits(input: PaymentInput, day: string) {
  const top = (limit: number) => { if (input.amount > limit) throw new AppError(422, `One payment of this kind can be up to ${taka(limit)}.`); };
  if (input.kind === 'recharge') {
    if (input.amount < rules.rechargeMin) throw new AppError(422, `The smallest recharge is ${taka(rules.rechargeMin)}.`);
    return top(rules.rechargeMax);
  }
  if (input.kind === 'wallet') return top(rules.walletLimit);
  if (input.kind !== 'bank') return top(rules.billLimit);
  if (input.network === 'npsb') return top(rules.npsbLimit);
  if (input.network === 'rtgs') {
    if (input.amount < rules.rtgsMin) throw new AppError(422, `RTGS is for ${taka(rules.rtgsMin)} or more. Use NPSB for less.`);
    if (isWeekend(day)) throw new AppError(422, 'RTGS is closed on Friday and Saturday. Use NPSB, or send on Sunday.');
  }
}

/** The same two warning signs as transfers inside the bank. Without this, a thief would simply use another bank or a wallet. */
async function findRisks(db: Db, userId: number, input: PaymentInput): Promise<string[]> {
  if (input.kind !== 'bank' && input.kind !== 'wallet') return [];
  const seen = (await db.query(
    `SELECT EXISTS (SELECT 1 FROM payments WHERE user_id = $1 AND kind = $2 AND name = $3 AND number = $4 AND status = 'completed' AND created_at < now() - interval '24 hours') AS known,
            (SELECT coalesce(sum(amount), 0)::bigint FROM payments WHERE user_id = $1 AND kind = $2 AND name = $3 AND number = $4 AND status NOT IN ('rejected','returned') AND created_at > now() - interval '24 hours') AS sent_today,
            (SELECT count(*)::int FROM payments WHERE user_id = $1 AND kind IN ('bank','wallet') AND created_at > now() - interval '10 minutes') AS recent`,
    [userId, input.kind, input.name, input.number])).rows[0];
  const reasons: string[] = [];
  if (!seen.known && seen.sent_today + input.amount > rules.newRecipientLimit) reasons.push('Large amount to a new recipient');
  if (seen.recent >= rules.rapidTransfers) reasons.push('Many transfers in a few minutes');
  return reasons;
}

/** Takes the money and the fee together. BEFTN arrives on the next working day; everything else is instant. */
async function complete(db: Db, p: Payment, day: string) {
  const posted = await post(db, { kind: 'payment', fromId: p.account_id, toId: await bankAccount(db, 'OUTSIDE'), amount: p.amount, note: `${p.name} ${hidden(p.number)}`, performedBy: p.user_id, key: `payment:${p.id}` });
  let left = posted.balances.get(p.account_id)!;
  if (p.fee) left = (await post(db, { kind: 'fee', fromId: p.account_id, toId: await bankAccount(db, 'FEES'), amount: p.fee, note: `Fee ${reference('PAY', p.id)}`, performedBy: p.user_id, key: `payment:${p.id}:fee` })).balances.get(p.account_id)!;
  const waits = p.network === 'beftn';
  await db.query('UPDATE payments SET status = $2, ready_day = $3 WHERE id = $1', [p.id, waits ? 'processing' : 'completed', waits ? nextWorkingDay(day) : null]);
  await notify(db, p.user_id, waits
    ? `${taka(p.amount)} is on the way to ${p.name} ${hidden(p.number)}. It arrives on ${nextWorkingDay(day)}. Ref ${reference('PAY', p.id)}. Balance ${taka(left)}.`
    : `${taka(p.amount)} paid to ${p.name} ${hidden(p.number)}. Ref ${reference('PAY', p.id)}. Balance ${taka(left)}. Not you? Lock your account now.`);
}

export const pay = (user: Pick<User, 'id'>, input: PaymentInput, key: string) => inTransaction((db) => payIn(db, user, input, key));

export async function payIn(db: Db, user: Pick<User, 'id'>, input: PaymentInput, key: string): Promise<Payment> {
  // Lock the customer first: two payments from two accounts still share one daily limit.
  await db.query('SELECT 1 FROM users WHERE id = $1 FOR UPDATE', [user.id]);
  await requireUnlocked(db, user.id);
  const account = (await lockAccounts(db, [input.accountId])).get(input.accountId);
  if (!account || account.user_id !== user.id) throw notFound('Account');
  const before = (await db.query<Payment>('SELECT * FROM payments WHERE user_id = $1 AND idempotency_key = $2', [user.id, key])).rows[0];
  if (before) {
    if (before.account_id !== input.accountId || before.amount !== input.amount || before.number !== input.number || before.name !== input.name) throw conflict('This payment key was already used for something else.');
    return before;
  }
  await requireService(db, 'payments');
  const day = await today(db);
  checkLimits(input, day);
  const fee = feeFor(input);
  if (account.status !== 'active') throw conflict(`Your account is ${account.status}.`);
  if (account.balance < input.amount + fee) throw new AppError(422, 'There is not enough balance.');
  const sent = (await db.query(`SELECT coalesce(sum(amount), 0)::bigint AS total FROM payments WHERE user_id = $1 AND day = $2 AND status NOT IN ('rejected','returned')`, [user.id, day])).rows[0].total;
  if (sent + input.amount > rules.outsideDailyLimit) throw new AppError(422, `The daily limit is ${taka(rules.outsideDailyLimit)}. You can send ${taka(Math.max(0, rules.outsideDailyLimit - sent))} more today.`);

  const risks = await findRisks(db, user.id, input);
  const payment = (await db.query<Payment>(
    `INSERT INTO payments (user_id, account_id, kind, network, name, number, amount, fee, note, status, risk_reasons, day, idempotency_key)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) RETURNING *`,
    [user.id, account.id, input.kind, input.kind === 'bank' ? input.network : null, input.name, input.number, input.amount, fee, input.note, risks.length ? 'under_review' : 'completed', risks, day, key])).rows[0];
  if (risks.length) await notify(db, user.id, `Your payment ${reference('PAY', payment.id)} of ${taka(input.amount)} is waiting for a safety check. No money has left your account. Not you? Lock your account now.`);
  else await complete(db, payment, day);
  await audit(db, user.id, risks.length ? 'payment.held' : 'payment.sent', reference('PAY', payment.id), { kind: input.kind, amount: input.amount, risks });
  return (await db.query<Payment>('SELECT * FROM payments WHERE id = $1', [payment.id])).rows[0];
}

export async function decidePayment(officer: User, paymentId: number, approve: boolean, note: string) {
  return inTransaction(async (db) => {
    const payment = (await db.query<Payment>('SELECT * FROM payments WHERE id = $1 FOR UPDATE', [paymentId])).rows[0];
    if (!payment) throw notFound('Payment');
    if (payment.status !== 'under_review') throw conflict('This payment was already decided.');
    if (approve) {
      await requireUnlocked(db, payment.user_id);
      await requireService(db, 'payments');
      const day = await today(db);
      if (payment.network === 'rtgs' && isWeekend(day)) throw badRequest('RTGS is closed on Friday and Saturday. Use NPSB, or send on Sunday.');
      await complete(db, payment, day);
    } else {
      await db.query(`UPDATE payments SET status = 'rejected' WHERE id = $1`, [paymentId]);
      await notify(db, payment.user_id, `Your payment ${reference('PAY', paymentId)} was stopped. No money left your account. Reason: ${note}`);
    }
    await db.query('UPDATE payments SET decided_by = $2, decision_note = $3 WHERE id = $1', [paymentId, officer.id, note]);
    await audit(db, officer.id, approve ? 'payment.released' : 'payment.rejected', reference('PAY', paymentId), { note });
  });
}

/** BEFTN payments arrive or come back. In this demo, an account number that starts with 9 does not exist at the other bank. */
export async function runPaymentDay(db: Db, day: string) {
  for (const p of (await db.query<Payment>(`SELECT * FROM payments WHERE status = 'processing' AND ready_day <= $1 ORDER BY id FOR UPDATE`, [day])).rows) {
    if (!p.number.startsWith('9')) {
      await db.query(`UPDATE payments SET status = 'completed' WHERE id = $1`, [p.id]);
      await notify(db, p.user_id, `Your payment ${reference('PAY', p.id)} of ${taka(p.amount)} has arrived at ${p.name}.`);
      continue;
    }
    // If the account is frozen now, this stays open and is tried again the next day.
    await attempt(db, async () => {
      await post(db, { kind: 'payment_return', fromId: await bankAccount(db, 'OUTSIDE'), toId: p.account_id, amount: p.amount, note: `Returned ${reference('PAY', p.id)}`, performedBy: await systemUser(db), key: `payment:${p.id}:return` });
      await db.query(`UPDATE payments SET status = 'returned', decision_note = 'The other bank does not know this account number' WHERE id = $1`, [p.id]);
      await notify(db, p.user_id, `Your payment ${reference('PAY', p.id)} came back. ${p.name} does not know this account number. ${taka(p.amount)} is in your account again.`);
    });
  }
}
