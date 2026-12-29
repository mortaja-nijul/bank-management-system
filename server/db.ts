import pg from 'pg';
import { config } from './config';

// Postgres sends bigint as text. Our amounts are far below JavaScript's safe limit, so numbers are fine.
pg.types.setTypeParser(pg.types.builtins.INT8, Number);
pg.types.setTypeParser(pg.types.builtins.NUMERIC, Number);

pg.types.setTypeParser(pg.types.builtins.DATE, (day) => day); // keep dates as "2026-12-29"

export const pool = new pg.Pool({ connectionString: config.databaseUrl });
export type Db = pg.Pool | pg.PoolClient;

/**
 * Runs all steps as one unit: either everything is saved, or nothing is.
 * If two units block each other, the database stops one of them. Nothing of it was saved, so it is safe to try again.
 */
export async function inTransaction<T>(work: (db: pg.PoolClient) => Promise<T>, triesLeft = 3): Promise<T> {
  try {
    return await runOnce(work);
  } catch (error) {
    const deadlock = (error as { code?: string }).code === '40P01';
    if (deadlock && triesLeft > 1) return inTransaction(work, triesLeft - 1);
    throw error;
  }
}

async function runOnce<T>(work: (db: pg.PoolClient) => Promise<T>): Promise<T> {
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    const result = await work(db);
    await db.query('COMMIT');
    return result;
  } catch (error) {
    await db.query('ROLLBACK');
    throw error;
  } finally {
    db.release();
  }
}
