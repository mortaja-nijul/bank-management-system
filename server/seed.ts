import { config } from './config';
import { pool } from './db';
import { fillDemoData } from './demo-data';
import { migrate } from './migrate';

/** Fills an empty database with demo data. A database that already has users is left alone. */
if (!config.demoMode) throw new Error('Demo data is only for DEMO_MODE=true.');
const { DEMO_PASSWORD, DEMO_PIN } = process.env;
if (!DEMO_PASSWORD || !DEMO_PIN) throw new Error('Set DEMO_PASSWORD and DEMO_PIN in .env.');
await migrate();
if ((await pool.query(`SELECT 1 FROM users WHERE role <> 'system' LIMIT 1`)).rowCount) {
  console.log('The database already has users. Nothing was changed.');
} else {
  await fillDemoData(DEMO_PASSWORD, DEMO_PIN);
  console.log('Demo data is ready. The demo logins are listed at /api/demo-logins.');
}
await pool.end();
