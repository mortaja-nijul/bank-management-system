import type { Db } from '../db';
import { conflict } from '../errors';
import { today } from './calendar';
import { addMonths, attempt } from './daily';
import { payIn, type PaymentInput } from './payments';
import { audit, notify, reference, taka } from './records';
import { transferIn } from './transfers';

export type Repeat = 'once' | 'week' | 'month';
type Transfer = { fromAccountId: number; toAccountNumber: string; amount: number; note: string };
type Schedule = { id: number; user_id: number; kind: string; details: PaymentInput | Transfer; amount: number; repeat: Repeat; first_day: string; runs: number; next_day: string };

function dayAfter(first: string, repeat: Repeat, runs: number): string {
  if (repeat === 'month') return addMonths(first, runs);
  const day = new Date(`${first}T00:00:00Z`);
  day.setUTCDate(day.getUTCDate() + 7 * runs);
  return day.toISOString().slice(0, 10);
}

/** Only tomorrow or later: something for today should be paid now, with its result on the screen. */
export async function addSchedule(db: Db, userId: number, kind: string, details: PaymentInput | Transfer, repeat: Repeat, firstDay: string) {
  if (firstDay <= await today(db)) throw conflict('Choose a day after today.');
  const active = (await db.query(`SELECT count(*)::int AS n FROM schedules WHERE user_id = $1 AND status = 'active'`, [userId])).rows[0].n;
  if (active >= 20) throw conflict('You can have up to 20 scheduled payments.');
  const id: number = (await db.query('INSERT INTO schedules (user_id, kind, details, amount, repeat, first_day, next_day) VALUES ($1, $2, $3, $4, $5, $6, $6) RETURNING id',
    [userId, kind, details, details.amount, repeat, firstDay])).rows[0].id;
  await audit(db, userId, 'schedule.added', reference('SCH', id), { kind, amount: details.amount, repeat });
  return { id };
}

/** Runs through the same functions as a normal payment, so limits, the emergency lock and safety checks all still count. */
export async function runScheduleDay(db: Db, day: string) {
  for (const s of (await db.query<Schedule>(`SELECT * FROM schedules WHERE status = 'active' AND next_day <= $1 ORDER BY id FOR UPDATE`, [day])).rows) {
    const key = `schedule:${s.id}:${s.runs}`;
    let result = 'completed';
    const problem = await attempt(db, async () => {
      const done = s.kind === 'transfer' ? await transferIn(db, { id: s.user_id }, s.details as Transfer, key) : await payIn(db, { id: s.user_id }, s.details as PaymentInput, key);
      result = done.status;
    });
    if (problem) await notify(db, s.user_id, `Your scheduled payment ${reference('SCH', s.id)} of ${taka(s.amount)} was not made on ${day}. ${problem}`);
    await db.query('UPDATE schedules SET runs = runs + 1, last_result = $2, status = $3, next_day = $4 WHERE id = $1',
      [s.id, problem ?? result, s.repeat === 'once' ? 'finished' : 'active', s.repeat === 'once' ? s.next_day : dayAfter(s.first_day, s.repeat, s.runs + 1)]);
  }
}
