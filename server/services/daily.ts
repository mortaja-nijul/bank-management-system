import type { Db } from '../db';
import { AppError } from '../errors';

/**
 * Tries one piece of the day's work. If a normal rule stops it, such as "not enough balance",
 * only this piece is undone and the reason is returned. A real error still stops the whole day.
 */
export async function attempt(db: Db, work: () => Promise<unknown>): Promise<string | null> {
  await db.query('SAVEPOINT one_piece');
  try {
    await work();
    await db.query('RELEASE SAVEPOINT one_piece');
    return null;
  } catch (error) {
    if (!(error instanceof AppError)) throw error;
    await db.query('ROLLBACK TO SAVEPOINT one_piece');
    return error.message;
  }
}

/** The next day that banks are open. Friday and Saturday are the weekend. */
export function nextWorkingDay(day: string): string {
  const date = new Date(`${day}T00:00:00Z`);
  do date.setUTCDate(date.getUTCDate() + 1); while (isWeekend(date.toISOString().slice(0, 10)));
  return date.toISOString().slice(0, 10);
}
export const isWeekend = (day: string) => [5, 6].includes(new Date(`${day}T00:00:00Z`).getUTCDay());

/** Adds months to the first day, so a plan that starts on the 31st comes back to the 31st when it can. */
export function addMonths(first: string, months: number): string {
  const [y, m, d] = first.split('-').map(Number);
  const last = new Date(Date.UTC(y, m - 1 + months + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m - 1 + months, Math.min(d, last))).toISOString().slice(0, 10);
}
