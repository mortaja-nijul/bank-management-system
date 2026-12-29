import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { createApp } from '../server/app';
import { inTransaction, pool } from '../server/db';
import type { Role } from '../server/permissions';
import { bankAccount, post } from '../server/services/ledger';
import { hash } from '../server/services/security';

export const app = createApp();
export const PASSWORD = 'Testing123';
export const PIN = '13579';
let next = 0;

/** Creates a login with this role and logs in through the real API. */
export async function login(role: Role) {
  const email = `${role}${next++}@test.bank`;
  const id: number = (await pool.query('INSERT INTO users (full_name, email, password_hash, pin_hash, role) VALUES ($1, $2, $3, $4, $5) RETURNING id',
    [`Test ${role}`, email, await hash(PASSWORD), await hash(PIN), role])).rows[0].id;
  const agent = request.agent(app);
  await agent.post('/api/auth/login').send({ email, password: PASSWORD }).expect(200);
  return { id, email, agent };
}
export type Login = Awaited<ReturnType<typeof login>>;

/** Opens an active account that already holds some taka. A current account earns no interest, so its balance stays easy to check. */
export async function account(userId: number, taka = 0, type = 'current') {
  const row = (await pool.query(`INSERT INTO accounts (user_id, type, status) VALUES ($1, $2, 'active') RETURNING id, account_number`, [userId, type])).rows[0];
  if (taka) await inTransaction(async (db) => post(db, { kind: 'deposit', fromId: await bankAccount(db, 'CASH'), toId: row.id, amount: taka * 100, performedBy: userId, key: randomUUID() }));
  return row as { id: number; account_number: string };
}
export const balance = async (id: number) => (await pool.query('SELECT balance FROM accounts WHERE id = $1', [id])).rows[0].balance / 100;

type Acc = { id: number; account_number: string };
export const send = (who: Login, from: Acc, to: Acc, amount: string, key: string = randomUUID(), pin = PIN) =>
  who.agent.post('/api/my/transfers').set('Idempotency-Key', key).send({ fromAccountId: from.id, toAccountNumber: to.account_number, amount, pin });
export const cash = (teller: Login, kind: string, to: Acc, amount: string, key: string = randomUUID()) =>
  teller.agent.post('/api/staff/cash').set('Idempotency-Key', key).send({ kind, accountNumber: to.account_number, amount });
export const papers = { birthDate: '1998-05-20', phone: '01712345678', address: 'House 12, Station Road, Rangpur', occupation: 'Teacher', nid: '1234567890', nomineeName: 'Rahima Begum', nomineeRelation: 'Mother' };
