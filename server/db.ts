import pg from 'pg';
import { config } from './config';

// Postgres sends bigint as text. Our amounts are far below JavaScript's safe limit, so numbers are fine.
pg.types.setTypeParser(pg.types.builtins.INT8, Number);
pg.types.setTypeParser(pg.types.builtins.NUMERIC, Number);

export const pool = new pg.Pool({ connectionString: config.databaseUrl });
export type Db = pg.Pool | pg.PoolClient;

/** Runs all steps as one unit: either everything is saved, or nothing is. */
export async function inTransaction<T>(work: (db: pg.PoolClient) => Promise<T>): Promise<T> {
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
