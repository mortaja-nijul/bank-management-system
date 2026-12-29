import { afterAll, beforeAll, beforeEach } from 'vitest';
import { pool } from '../server/db';
import { migrate } from '../server/migrate';

beforeAll(migrate);
beforeEach(async () => {
  await pool.query(`TRUNCATE users, accounts, session RESTART IDENTITY CASCADE;
    INSERT INTO accounts (account_number, type, status) VALUES ('CASH', 'internal', 'active'), ('LOANS', 'internal', 'active');
    UPDATE services SET is_active = true, message = ''`);
});
afterAll(() => pool.end());
