import { rules } from '../config';
import { inTransaction, type Db } from '../db';
import { AppError, conflict, notFound } from '../errors';
import type { User } from '../middleware';
import { today } from './calendar';
import { systemUser } from './cards';
import { addMonths, attempt } from './daily';
import { bankAccount, post } from './ledger';
import { audit, notify, reference, taka } from './records';
import { requireService, requireUnlocked } from './security';

export async function applyForLoan(user: User, input: { accountId: number; amount: number; months: number; purpose: string }) {
  return inTransaction(async (db) => {
    await requireService(db, 'loan_applications');
    await requireUnlocked(db, user.id);
    if (input.amount < rules.loanMin || input.amount > rules.loanMax) throw new AppError(422, `A loan can be ${taka(rules.loanMin)} to ${taka(rules.loanMax)}.`);
    const account = (await db.query('SELECT status FROM accounts WHERE id = $1 AND user_id = $2', [input.accountId, user.id])).rows[0];
    if (!account) throw notFound('Account');
    if (account.status !== 'active') throw conflict('The account must be active.');
    const total = input.amount + Math.round((input.amount * rules.loanAnnualRate * input.months) / 1200);
    const saved = await db.query(
      `INSERT INTO loans (user_id, account_id, principal, months, annual_rate, total_payable, outstanding, purpose)
       VALUES ($1, $2, $3, $4, $5, $6, $6, $7) ON CONFLICT DO NOTHING RETURNING *`,
      [user.id, input.accountId, input.amount, input.months, rules.loanAnnualRate, total, input.purpose]);
    if (!saved.rowCount) throw conflict('You already have an open loan or application.');
    await audit(db, user.id, 'loan.applied', reference('LON', saved.rows[0].id), { amount: input.amount });
    return saved.rows[0];
  });
}

/** Step 1: the loan officer checks the application. The officer can never pay the money out. */
export async function reviewLoan(officer: User, loanId: number, recommend: boolean, note: string) {
  return inTransaction(async (db) => {
    const saved = await db.query(
      `UPDATE loans SET status = $2, officer_id = $3, officer_note = $4 WHERE id = $1 AND status = 'submitted' RETURNING user_id`,
      [loanId, recommend ? 'recommended' : 'declined', officer.id, note]);
    if (!saved.rowCount) throw conflict('This application is not waiting for a review.');
    await notify(db, saved.rows[0].user_id, `Loan ${reference('LON', loanId)}: ${recommend ? 'checked and sent to the manager' : 'declined'}.`);
    await audit(db, officer.id, recommend ? 'loan.recommended' : 'loan.declined', reference('LON', loanId), { note });
  });
}

/** Step 2: the manager decides. The money can only go to the applicant's own account. */
export async function decideLoan(manager: User, loanId: number, approve: boolean) {
  return inTransaction(async (db) => {
    const loan = (await db.query('SELECT * FROM loans WHERE id = $1 FOR UPDATE', [loanId])).rows[0];
    if (!loan) throw notFound('Loan');
    if (loan.status !== 'recommended') throw conflict('This loan is not waiting for a decision.');
    if (loan.officer_id === manager.id) throw new AppError(403, 'A different person must approve this loan.');
    if (approve) {
      await post(db, { kind: 'loan_disbursement', fromId: await bankAccount(db, 'LOANS'), toId: loan.account_id, amount: loan.principal, note: reference('LON', loanId), performedBy: manager.id, key: `loan:${loanId}` });
    }
    await db.query('UPDATE loans SET status = $2, manager_id = $3 WHERE id = $1', [loanId, approve ? 'active' : 'declined', manager.id]);
    if (approve) await makePlan(db, loan, await today(db));
    await notify(db, loan.user_id, `Loan ${reference('LON', loanId)} was ${approve ? `approved. ${taka(loan.principal)} is in your account. If you did not apply for a loan, tell us now` : 'declined'}.`);
    await audit(db, manager.id, approve ? 'loan.approved' : 'loan.declined', reference('LON', loanId));
  });
}

export async function repayLoan(user: User, loanId: number, amount: number, key: string) {
  return inTransaction(async (db) => {
    await requireUnlocked(db, user.id);
    const loan = (await db.query('SELECT * FROM loans WHERE id = $1 AND user_id = $2 FOR UPDATE', [loanId, user.id])).rows[0];
    if (!loan) throw notFound('Loan');
    const before = (await db.query(`SELECT amount, note FROM transactions WHERE performed_by = $1 AND idempotency_key = $2`, [user.id, key])).rows[0];
    if (before) {
      if (before.amount !== amount || before.note !== reference('LON', loanId)) throw conflict('This payment key was already used for something else.');
      return { outstanding: loan.outstanding, status: loan.status };
    }
    if (loan.status !== 'active') throw conflict('This loan is not active.');
    if (amount > loan.outstanding) throw new AppError(422, `Only ${taka(loan.outstanding)} is left to pay.`);
    // Principal and interest both go to the LOANS book in this version.
    await post(db, { kind: 'loan_repayment', fromId: loan.account_id, toId: await bankAccount(db, 'LOANS'), amount, note: reference('LON', loanId), performedBy: user.id, key });
    const { outstanding, status } = await countPayment(db, loan, amount);
    await audit(db, user.id, 'loan.repayment', reference('LON', loanId), { amount });
    return { outstanding, status };
  });
}

type Loan = { id: number; user_id: number; account_id: number; months: number; total_payable: number; outstanding: number };

/** One line for each month. The last one takes the small rest, so the lines add up to exactly the total. */
export function instalments(total: number, months: number): number[] {
  const each = Math.ceil(total / months);
  return Array.from({ length: months }, (_, i) => Math.max(0, Math.min(each, total - each * i))).filter((a) => a > 0);
}
async function makePlan(db: Db, loan: Loan, day: string) {
  for (const [i, amount] of instalments(loan.total_payable, loan.months).entries()) {
    await db.query('INSERT INTO loan_instalments (loan_id, n, due_day, amount) VALUES ($1, $2, $3, $4)', [loan.id, i + 1, addMonths(day, i + 1), amount]);
  }
}

/** Fills the oldest unpaid instalment first. Extra money goes to the next ones. */
async function countPayment(db: Db, loan: Loan, amount: number) {
  let rest = amount;
  for (const i of (await db.query('SELECT n, amount - paid AS open FROM loan_instalments WHERE loan_id = $1 AND paid < amount ORDER BY n', [loan.id])).rows) {
    if (!rest) break;
    const part = Math.min(rest, i.open);
    await db.query('UPDATE loan_instalments SET paid = paid + $3 WHERE loan_id = $1 AND n = $2', [loan.id, i.n, part]);
    rest -= part;
  }
  const outstanding = loan.outstanding - amount;
  const status = outstanding === 0 ? 'repaid' : 'active';
  await db.query('UPDATE loans SET outstanding = $2, status = $3 WHERE id = $1', [loan.id, outstanding, status]);
  await notify(db, loan.user_id, `Loan payment of ${taka(amount)} received. ${taka(outstanding)} left.`);
  return { outstanding, status };
}

/** Takes each instalment on its day. If the balance is too small, it is marked late and tried again every day. */
export async function runLoanDay(db: Db, day: string) {
  for (const { id } of (await db.query(`SELECT DISTINCT l.id FROM loans l JOIN loan_instalments i ON i.loan_id = l.id WHERE l.status = 'active' AND i.paid < i.amount AND i.due_day <= $1 ORDER BY l.id`, [day])).rows) {
    const loan = (await db.query<Loan>('SELECT * FROM loans WHERE id = $1 FOR UPDATE', [id])).rows[0];
    const due: number = (await db.query('SELECT sum(amount - paid)::bigint AS due FROM loan_instalments WHERE loan_id = $1 AND due_day <= $2', [id, day])).rows[0].due;
    const failed = await attempt(db, async () => {
      await post(db, { kind: 'loan_repayment', fromId: loan.account_id, toId: await bankAccount(db, 'LOANS'), amount: due, note: reference('LON', id), performedBy: await systemUser(db), key: `loan:${id}:${day}` });
      await countPayment(db, loan, due);
    });
    if (!failed) continue;
    const late = await db.query('UPDATE loan_instalments SET was_late = true WHERE loan_id = $1 AND due_day = $2 AND paid < amount RETURNING n', [id, day]);
    if (late.rowCount) await notify(db, loan.user_id, `Loan ${reference('LON', id)}: ${taka(due)} could not be taken on ${day}. Add money today. A late payment counts in your credit history.`);
  }
}
