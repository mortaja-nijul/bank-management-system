import connectPgSimple from 'connect-pg-simple';
import express from 'express';
import { rateLimit } from 'express-rate-limit';
import session from 'express-session';
import helmet from 'helmet';
import { config } from './config';
import { pool } from './db';
import { currentUser, handleErrors, loadUser, requireLogin } from './middleware';
import { auth } from './routes/auth';
import { cards, staffCards } from './routes/cards';
import { complaints } from './routes/complaints';
import { customer } from './routes/customer';
import { profile, staffProfile } from './routes/profile';
import { payments, staffPayments } from './routes/payments';
import { staff } from './routes/staff';

export function createApp() {
  const app = express();
  app.set('trust proxy', config.isProduction ? 1 : false);
  app.use(helmet());
  app.use(express.json({ limit: '20kb' }));
  const PgStore = connectPgSimple(session);
  app.use(session({
    name: 'bank.sid',
    store: new PgStore({ pool, pruneSessionInterval: config.isTest ? false : 900 }),
    secret: config.sessionSecret, resave: false, saveUninitialized: false, rolling: true,
    // "strict" means another website can never use a customer's login to send a request.
    cookie: { httpOnly: true, sameSite: 'strict', secure: config.isProduction, maxAge: 15 * 60 * 1000 },
  }));
  if (!config.isTest) {
    app.use('/api', rateLimit({ windowMs: 60_000, limit: 300 }));
    app.use('/api/auth/login', rateLimit({ windowMs: 60_000, limit: 20 }));
    app.use('/api/auth/code', rateLimit({ windowMs: 60_000, limit: 20 }));
    app.use('/api/auth/register', rateLimit({ windowMs: 3_600_000, limit: 20 }));
    app.use('/api/my/recipient', rateLimit({ windowMs: 60_000, limit: 20 }));
  }
  app.use(loadUser);

  app.get('/api/health', async (_req, res) => { await pool.query('SELECT 1'); res.json({ ok: true }); });
  // Tells everyone which services are working, so nobody has to guess.
  app.get('/api/services', async (_req, res) => { res.json((await pool.query('SELECT name, is_active, message, updated_at FROM services ORDER BY name')).rows); });
  app.get('/api/demo-logins', async (_req, res) => {
    if (!config.demoMode) return void res.json({ logins: [] });
    const logins = (await pool.query('SELECT full_name, email, role FROM users WHERE is_demo ORDER BY id')).rows;
    res.json({ logins, password: process.env.DEMO_PASSWORD, pin: process.env.DEMO_PIN });
  });
  app.get('/api/notifications', requireLogin, async (req, res) => {
    res.json((await pool.query('SELECT id, message, is_read, created_at FROM notifications WHERE user_id = $1 ORDER BY id DESC LIMIT 50', [currentUser(req).id])).rows);
  });
  app.post('/api/notifications/read', requireLogin, async (req, res) => {
    await pool.query('UPDATE notifications SET is_read = true WHERE user_id = $1 AND NOT is_read', [currentUser(req).id]);
    res.json({ ok: true });
  });

  app.use('/api/auth', auth);
  app.use('/api/my/cards', cards);
  app.get('/api/branches', async (_req, res) => { res.json((await pool.query('SELECT id, name, district FROM branches ORDER BY id')).rows); });
  app.use('/api/my', profile);
  app.use('/api/my', payments);
  app.use('/api/my', customer);
  app.use('/api/complaints', complaints);
  app.use('/api/staff/cards', staffCards);
  app.use('/api/staff', staffProfile);
  app.use('/api/staff', staffPayments);
  app.use('/api/staff', staff);
  app.use('/api', (_req, res) => { res.status(404).json({ error: 'Not found.' }); });
  app.use(handleErrors);
  return app;
}
