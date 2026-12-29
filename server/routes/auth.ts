import bcrypt from 'bcryptjs';
import { Router, type Request } from 'express';
import { z } from 'zod';
import { config, rules } from '../config';
import { pool } from '../db';
import { AppError, conflict, forbidden } from '../errors';
import { currentUser, requireLogin } from '../middleware';
import { permissionsOf } from '../permissions';
import { audit, notify } from '../services/records';
import { hash } from '../services/security';
import { checkCode } from '../services/two-step';
import * as v from '../validation';

export const auth = Router();
// Compared when the email does not exist, so both cases take the same time.
const nobody = bcrypt.hashSync('nobody', config.hashRounds);

auth.post('/register', async (req, res) => {
  const body = z.object({ fullName: v.fullName, email: v.email, password: v.newPassword }).parse(req.body);
  const saved = await pool.query(
    `INSERT INTO users (full_name, email, password_hash, role) VALUES ($1, $2, $3, 'customer') ON CONFLICT (email) DO NOTHING RETURNING id`,
    [body.fullName, body.email, await hash(body.password)]);
  if (!saved.rowCount) throw conflict('This email already has a login.');
  await audit(pool, saved.rows[0].id, 'user.registered');
  res.status(201).json({ ok: true });
});

/** Counts wrong passwords and wrong codes together. After 5, this email must wait. */
async function requireTriesLeft(email: string) {
  const recent = await pool.query(
    `SELECT count(*)::int AS failures FROM login_events WHERE email = $1 AND NOT success AND created_at > now() - make_interval(mins => $2)
     AND created_at > coalesce((SELECT max(created_at) FROM login_events WHERE email = $1 AND success), '-infinity')`, [email, rules.lockMinutes]);
  if (recent.rows[0].failures >= rules.loginTries) throw new AppError(429, `Too many wrong tries. Wait ${rules.lockMinutes} minutes.`);
}
const deviceOf = (req: Request) => (req.get('User-Agent') ?? 'unknown').slice(0, 200);
const record = (req: Request, userId: number | null, email: string, success: boolean) =>
  pool.query('INSERT INTO login_events (user_id, email, success, ip, device) VALUES ($1, $2, $3, $4, $5)', [userId, email, success, req.ip ?? '', deviceOf(req)]);
// A new session id after login stops session fixation attacks.
const freshSession = (req: Request) => new Promise<void>((done, fail) => req.session.regenerate((e) => (e ? fail(e) : done())));
async function enter(req: Request, user: { id: number; email: string }) {
  const known = (await pool.query('SELECT 1 FROM login_events WHERE user_id = $1 AND success AND device = $2 LIMIT 1', [user.id, deviceOf(req)])).rowCount;
  await record(req, user.id, user.email, true);
  if (!known) await notify(pool, user.id, 'New device login on your account. If this was not you, change your password and lock your account.');
  await freshSession(req);
  req.session.userId = user.id;
  await audit(pool, user.id, 'login');
}

auth.post('/login', async (req, res) => {
  const body = z.object({ email: v.email, password: z.string().max(200) }).parse(req.body);
  await requireTriesLeft(body.email);
  const user = (await pool.query('SELECT id, email, password_hash, is_active, totp_on FROM users WHERE email = $1', [body.email])).rows[0];
  const ok = (await bcrypt.compare(body.password, user?.password_hash ?? nobody)) && user?.is_active === true;
  if (!ok) {
    await record(req, user?.id ?? null, body.email, false);
    throw new AppError(401, 'The email or password is not correct.');
  }
  if (user.totp_on) {
    // The password was right, but this session can do nothing until the code is right too.
    await freshSession(req);
    req.session.waitingUserId = user.id;
    req.session.waitingUntil = Date.now() + 5 * 60_000;
    return void res.json({ needsCode: true });
  }
  await enter(req, user);
  res.json({ ok: true });
});

auth.post('/code', async (req, res) => {
  const { code } = z.object({ code: z.string().trim().toLowerCase().regex(/^(\d{6}|[a-z2-9]{10})$/, 'The code has 6 digits.') }).parse(req.body);
  const id = req.session.waitingUserId;
  if (!id || (req.session.waitingUntil ?? 0) < Date.now()) throw new AppError(401, 'Please log in first.');
  const user = (await pool.query('SELECT id, email FROM users WHERE id = $1 AND is_active AND totp_on', [id])).rows[0];
  if (!user) throw new AppError(401, 'Please log in first.');
  await requireTriesLeft(user.email);
  if (!(await checkCode(pool, user.id, code))) {
    await record(req, user.id, user.email, false);
    throw new AppError(401, 'The code is not correct. Wait for a new one and try again.');
  }
  await enter(req, user);
  res.json({ ok: true });
});

auth.post('/logout', requireLogin, async (req, res) => {
  await audit(pool, currentUser(req).id, 'logout');
  await new Promise<void>((done, fail) => req.session.destroy((e) => (e ? fail(e) : done())));
  res.clearCookie('bank.sid').json({ ok: true });
});

auth.get('/me', requireLogin, (req, res) => {
  const user = currentUser(req);
  res.json({ ...user, permissions: permissionsOf(user.role) });
});

auth.post('/change-password', requireLogin, async (req, res) => {
  const user = currentUser(req);
  if (user.is_demo) throw forbidden('Demo logins cannot be changed.');
  const body = z.object({ oldPassword: z.string().max(200), newPassword: v.newPassword }).parse(req.body);
  const saved = (await pool.query('SELECT password_hash FROM users WHERE id = $1', [user.id])).rows[0];
  if (!(await bcrypt.compare(body.oldPassword, saved.password_hash))) throw forbidden('The old password is not correct.');
  await pool.query('UPDATE users SET password_hash = $2 WHERE id = $1', [user.id, await hash(body.newPassword)]);
  // Log out every other device.
  await pool.query(`DELETE FROM session WHERE (sess->>'userId')::int = $1 AND sid <> $2`, [user.id, req.sessionID]);
  await audit(pool, user.id, 'password.changed');
  await notify(pool, user.id, 'Your password was changed.');
  res.json({ ok: true });
});
