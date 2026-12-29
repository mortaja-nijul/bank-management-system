import { inTransaction, type Db } from '../db';
import { runCardDay } from './card-bills';
import { runLoanDay } from './loans';
import { runPaymentDay } from './payments';
import { runSavingsDay } from './savings';
import { runScheduleDay } from './schedules';

/** The bank's own date. It equals the real date in Dhaka unless a demo bank has moved it forward. */
export async function today(db: Db): Promise<string> {
  return (await db.query(`SELECT ((now() AT TIME ZONE 'Asia/Dhaka')::date + offset_days)::text AS day FROM bank_calendar`)).rows[0].day;
}

/**
 * Does the daily work for every day that is not finished yet, one day at a time and in order.
 * The calendar row is locked, so two servers cannot do the same day twice.
 */
export async function catchUp(moveDays = 0): Promise<{ day: string; daysDone: number }> {
  return inTransaction(async (db) => {
    const calendar = (await db.query('SELECT last_day::text FROM bank_calendar FOR UPDATE')).rows[0];
    if (moveDays) await db.query('UPDATE bank_calendar SET offset_days = offset_days + $1', [moveDays]);
    const until = await today(db);
    const days = (await db.query(`SELECT generate_series($1::date + 1, $2::date, '1 day')::date::text AS day`, [calendar.last_day, until])).rows;
    for (const { day } of days) {
      await runSavingsDay(db, day);
      await runPaymentDay(db, day);
      await runLoanDay(db, day);
      await runScheduleDay(db, day);
      await runCardDay(db, day);
    }
    await db.query('UPDATE bank_calendar SET last_day = greatest(last_day, $1::date)', [until]);
    return { day: until, daysDone: days.length };
  });
}
