import type { Db } from '../db';

/**
 * What this bank knows about how a customer pays back. A real bank asks the central bank's Credit Information Bureau (CIB);
 * this demo looks only at its own records.
 */
export async function creditHistory(db: Db, userId: number) {
  const r = (await db.query(
    `SELECT (SELECT count(*)::int FROM loan_instalments i JOIN loans l ON l.id = i.loan_id WHERE l.user_id = $1 AND i.paid = i.amount AND NOT i.was_late) AS paid_on_time,
            (SELECT count(*)::int FROM loan_instalments i JOIN loans l ON l.id = i.loan_id WHERE l.user_id = $1 AND i.was_late) AS late_loan,
            (SELECT count(*)::int FROM loan_instalments i JOIN loans l ON l.id = i.loan_id WHERE l.user_id = $1 AND i.was_late AND i.paid < i.amount) AS unpaid_now,
            (SELECT count(*)::int FROM card_bills b JOIN cards c ON c.id = b.card_id WHERE c.user_id = $1 AND b.status IN ('paid','part_paid')) AS bills_on_time,
            (SELECT count(*)::int FROM card_bills b JOIN cards c ON c.id = b.card_id WHERE c.user_id = $1 AND b.status = 'overdue') AS late_bills,
            (SELECT count(*)::int FROM cheques q JOIN accounts a ON a.id = q.account_id WHERE a.user_id = $1 AND q.returned > 0) AS returned_cheques,
            (SELECT coalesce(sum(outstanding), 0)::bigint FROM loans WHERE user_id = $1 AND status = 'active') AS loan_owed,
            (SELECT coalesce(sum(greatest(balance, 0)), 0)::bigint FROM cards WHERE user_id = $1) AS card_owed`, [userId])).rows[0];
  const problems = r.late_loan + r.late_bills + r.returned_cheques;
  const grade: 'none' | 'good' | 'fair' | 'poor' = r.unpaid_now || problems > 2 ? 'poor' : problems ? 'fair' : r.paid_on_time + r.bills_on_time ? 'good' : 'none';
  return { ...r, grade } as Record<'paid_on_time' | 'late_loan' | 'unpaid_now' | 'bills_on_time' | 'late_bills' | 'returned_cheques' | 'loan_owed' | 'card_owed', number> & { grade: typeof grade };
}
