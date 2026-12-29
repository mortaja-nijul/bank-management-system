import { afterAll, beforeAll, beforeEach } from 'vitest';
import { pool } from '../server/db';
import { migrate } from '../server/migrate';

beforeAll(migrate);
beforeEach(async () => {
  await pool.query(`TRUNCATE users, accounts, session RESTART IDENTITY CASCADE;
    INSERT INTO accounts (account_number, type, status) VALUES ('CASH', 'internal', 'active'), ('LOANS', 'internal', 'active'), ('CARDS', 'internal', 'active'), ('MERCHANTS', 'internal', 'active'), ('CARD_INCOME', 'internal', 'active'),
      ('PLANS', 'internal', 'active'), ('OUTSIDE', 'internal', 'active'), ('INTEREST', 'internal', 'active'), ('TAX', 'internal', 'active'), ('FEES', 'internal', 'active');
    INSERT INTO users (full_name, email, password_hash, role, is_active) VALUES ('Automatic work', 'system@bank.internal', '-', 'system', false);
    UPDATE bank_calendar SET offset_days = 0, last_day = (now() AT TIME ZONE 'Asia/Dhaka')::date;
    UPDATE services SET is_active = true, message = ''`);
});
afterAll(() => pool.end());
