import bcrypt from 'bcryptjs';
import { config, rules } from '../config';
import { inTransaction, type Db } from '../db';
import { AppError, badRequest, forbidden } from '../errors';
import { audit, notify } from './records';

export const hash = (secret: string) => bcrypt.hash(secret, config.hashRounds);

/**
 * Checks the transaction PIN. A stolen password alone cannot move money.
 * The failure count is saved before the error is thrown, so it is never rolled back.
 */
export async function checkPin(userId: number, pin: string) {
  const problem = await inTransaction(async (db): Promise<AppError | null> => {
    const user = (await db.query('SELECT pin_hash, pin_failures, pin_locked_until > now() AS locked FROM users WHERE id = $1 FOR UPDATE', [userId])).rows[0];
    if (!user.pin_hash) return badRequest('Set your transaction PIN first.');
    if (user.locked) return new AppError(423, `Too many wrong PINs. Try again after ${rules.lockMinutes} minutes.`);
    if (await bcrypt.compare(pin, user.pin_hash)) {
      if (user.pin_failures) await db.query('UPDATE users SET pin_failures = 0 WHERE id = $1', [userId]);
      return null;
    }
    if (user.pin_failures + 1 >= rules.pinTries) {
      await db.query(`UPDATE users SET pin_failures = 0, pin_locked_until = now() + make_interval(mins => $2) WHERE id = $1`, [userId, rules.lockMinutes]);
      await notify(db, userId, 'Your PIN was entered wrong 3 times. If this was not you, lock your account now.');
      await audit(db, userId, 'pin.locked');
    } else {
      await db.query('UPDATE users SET pin_failures = pin_failures + 1 WHERE id = $1', [userId]);
    }
    return forbidden('The PIN is not correct.');
  });
  if (problem) throw problem;
}

export async function requireService(db: Db, name: 'transfers' | 'loan_applications' | 'new_accounts' | 'cards' | 'debit_cards' | 'savings_plans' | 'payments') {
  const service = (await db.query('SELECT is_active, message FROM services WHERE name = $1', [name])).rows[0];
  if (!service.is_active) throw new AppError(503, service.message || 'This service is paused for safety. Your money is safe.');
}

/** The emergency lock. FOR SHARE makes a lock pressed at the same moment wait its turn, so nothing slips through. */
export async function requireUnlocked(db: Db, userId: number) {
  const user = (await db.query('SELECT digital_locked, is_active FROM users WHERE id = $1 FOR SHARE', [userId])).rows[0];
  if (user.digital_locked || !user.is_active) throw new AppError(423, 'Digital banking is locked for this customer. The bank must unlock it.');
}
