import type { NextFunction, Request, Response } from 'express';
import { z } from 'zod';
import { pool } from './db';
import { AppError, badRequest, forbidden } from './errors';
import { can, type Permission, type Role } from './permissions';
import { audit } from './services/records';

export type User = { id: number; full_name: string; email: string; role: Role; is_demo: boolean; digital_locked: boolean; has_pin: boolean; branch_id: number | null };

declare module 'express-session' { interface SessionData { userId: number; waitingUserId: number; waitingUntil: number } }
declare global { namespace Express { interface Request { user?: User } } }

/** Reads the user on every request, so a disabled login or a changed role counts at once. */
export async function loadUser(req: Request, _res: Response, next: NextFunction) {
  if (req.session.userId) {
    const found = await pool.query<User>(
      `SELECT id, full_name, email, role, is_demo, digital_locked, branch_id, pin_hash IS NOT NULL AS has_pin
       FROM users WHERE id = $1 AND is_active`, [req.session.userId]);
    req.user = found.rows[0];
  }
  next();
}

export function currentUser(req: Request): User {
  if (!req.user) throw new AppError(401, 'Please log in first.');
  return req.user;
}
export const requireLogin = (req: Request, _res: Response, next: NextFunction) => { currentUser(req); next(); };

/** Stops anyone without the permission, and records the attempt. */
export const allow = (permission: Permission) => async (req: Request, _res: Response, next: NextFunction) => {
  const user = currentUser(req);
  if (!can(user.role, permission)) {
    await audit(pool, user.id, 'access.denied', `${req.method} ${req.baseUrl}${req.path}`.slice(0, 200), { needs: permission });
    throw forbidden();
  }
  next();
};

/** The app sends a new key for each payment. Sending the same key again never moves the money twice. */
export function idempotencyKey(req: Request): string {
  const key = z.uuid().safeParse(req.get('Idempotency-Key'));
  if (!key.success) throw badRequest('The Idempotency-Key header must be a UUID.');
  return key.data;
}

export function handleErrors(error: unknown, _req: Request, res: Response, _next: NextFunction) {
  if (error instanceof AppError) return void res.status(error.status).json({ error: error.message });
  if (error instanceof z.ZodError) {
    const fields = Object.fromEntries(error.issues.map((i) => [i.path.join('.'), i.message]));
    return void res.status(400).json({ error: error.issues[0].message, fields });
  }
  if ((error as { code?: string }).code === '23505') return void res.status(409).json({ error: 'This was already done.' });
  const status = (error as { status?: number }).status;
  if (status && status >= 400 && status < 500) return void res.status(status).json({ error: 'The request could not be read.' });
  console.error(error);
  res.status(500).json({ error: 'Something went wrong. Check your history before trying again.' });
}
