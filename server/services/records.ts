import type { Db } from '../db';

/** Writes one line to the audit log: who did what, to which record. */
export async function audit(db: Db, actorId: number | null, action: string, target = '', details: object = {}) {
  await db.query('INSERT INTO audit_log (actor_id, action, target, details) VALUES ($1, $2, $3, $4)', [actorId, action, target, details]);
}

export async function notify(db: Db, userId: number | null, message: string) {
  if (userId) await db.query('INSERT INTO notifications (user_id, message) VALUES ($1, $2)', [userId, message]);
}

/** 13305000 paisa -> "BDT 1,33,050.00", grouped by lakh as in Bangladesh. */
export const taka = (paisa: number) => `BDT ${(paisa / 100).toLocaleString('en-IN', { minimumFractionDigits: 2 })}`;
/** Shows only the last 4 digits: "******0001" */
export const mask = (accountNumber: string) => accountNumber.slice(-4).padStart(accountNumber.length, '*');
export const reference = (prefix: string, id: number) => `${prefix}-${String(id).padStart(6, '0')}`;
