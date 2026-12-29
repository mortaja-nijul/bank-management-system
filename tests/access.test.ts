import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { roles, type Role } from '../server/permissions';
import { account, app, login, PASSWORD, send } from './helpers';

// Every protected address and the only roles that may use it. Written by hand, separately from permissions.ts,
// so that a mistake there makes a test fail.
const table: [string, string, Role[]][] = [
  ['get', '/api/my/accounts', ['customer']],
  ['post', '/api/my/transfers', ['customer']],
  ['post', '/api/my/lock', ['customer']],
  ['post', '/api/my/loans', ['customer']],
  ['get', '/api/staff/accounts/lookup/1000000001', ['teller', 'manager', 'risk_officer', 'auditor']],
  ['get', '/api/staff/accounts', ['manager', 'auditor']],
  ['post', '/api/staff/accounts/1/status', ['manager']],
  ['get', '/api/staff/drawer', ['teller']],
  ['post', '/api/staff/drawer/open', ['teller']],
  ['post', '/api/staff/drawer/close', ['teller']],
  ['post', '/api/staff/cash', ['teller']],
  ['get', '/api/staff/cash/pending', ['manager']],
  ['post', '/api/staff/cash/1/decision', ['manager']],
  ['get', '/api/staff/drawers', ['manager']],
  ['post', '/api/staff/drawers/1/review', ['manager']],
  ['get', '/api/staff/reports/summary', ['manager', 'auditor']],
  ['get', '/api/staff/loans', ['loan_officer', 'manager', 'auditor']],
  ['post', '/api/staff/loans/1/review', ['loan_officer']],
  ['post', '/api/staff/loans/1/decision', ['manager']],
  ['get', '/api/staff/risk/transfers', ['risk_officer']],
  ['post', '/api/staff/risk/transfers/1/decision', ['risk_officer']],
  ['get', '/api/staff/risk/locked-customers', ['risk_officer']],
  ['post', '/api/staff/risk/customers/1/unlock', ['risk_officer']],
  ['get', '/api/staff/risk/failed-logins', ['risk_officer']],
  ['post', '/api/staff/risk/services/transfers', ['risk_officer']],
  ['get', '/api/staff/customers', ['support']],
  ['get', '/api/staff/audit', ['auditor', 'admin']],
  ['get', '/api/staff/ledger/check', ['auditor']],
  ['get', '/api/staff/users', ['admin']],
  ['post', '/api/staff/users', ['admin']],
  ['patch', '/api/staff/users/99999', ['admin']],
  ['get', '/api/my/cards', ['customer']],
  ['post', '/api/my/cards/eligibility', ['customer']],
  ['post', '/api/my/cards/1/payments', ['customer']],
  ['post', '/api/my/cards/1/status', ['customer']],
  ['get', '/api/staff/cards', ['card_officer', 'manager', 'auditor']],
  ['get', '/api/staff/cards/applications', ['card_officer', 'manager', 'auditor']],
  ['post', '/api/staff/cards/applications/1/review', ['card_officer']],
  ['post', '/api/staff/cards/applications/1/decision', ['manager']],
  ['get', '/api/staff/cards/disputes', ['card_officer']],
  ['post', '/api/staff/cards/disputes/1/decision', ['card_officer']],
  ['get', '/api/staff/cards/calendar', ['card_officer', 'manager']],
  ['post', '/api/staff/cards/calendar', ['card_officer', 'manager']],
  ['get', '/api/my/kyc', ['customer']],
  ['post', '/api/my/kyc', ['customer']],
  ['get', '/api/my/credit-history', ['customer']],
  ['get', '/api/my/cheques', ['customer']],
  ['post', '/api/my/cheque-books', ['customer']],
  ['post', '/api/my/cheques/1000001/stop', ['customer']],
  ['get', '/api/my/two-step', ['customer']],
  ['get', '/api/staff/kyc', ['manager']],
  ['post', '/api/staff/kyc/1/decision', ['manager']],
  ['get', '/api/staff/cheque-books', ['teller']],
  ['post', '/api/staff/cheque-books/1/decision', ['teller']],
  ['post', '/api/staff/cheques/pay', ['teller']],
  ['get', '/api/staff/credit-history/1', ['loan_officer', 'card_officer', 'manager']],
  ['get', '/api/my/payments', ['customer']],
  ['post', '/api/my/payments', ['customer']],
  ['post', '/api/my/qr/pay', ['customer']],
  ['post', '/api/my/schedules', ['customer']],
  ['delete', '/api/my/schedules/1', ['customer']],
  ['get', '/api/my/savings', ['customer']],
  ['post', '/api/my/savings', ['customer']],
  ['post', '/api/my/savings/1/close', ['customer']],
  ['post', '/api/my/tax-return', ['customer']],
  ['get', '/api/my/debit-cards', ['customer']],
  ['post', '/api/my/debit-cards/1/status', ['customer']],
  ['get', '/api/staff/debit-cards', ['card_officer']],
  ['post', '/api/staff/debit-cards/1/decision', ['card_officer']],
  ['get', '/api/staff/risk/payments', ['risk_officer']],
  ['post', '/api/staff/risk/payments/1/decision', ['risk_officer']],
  ['get', '/api/complaints', ['customer', 'support', 'manager']],
  ['post', '/api/complaints', ['customer']],
];

describe('each role reaches only its own work', () => {
  it.each(roles)('%s', async (role) => {
    const who = await login(role);
    for (const [method, url, allowed] of table) {
      const res = await (who.agent as any)[method](url).send({});
      expect(res.status === 403 ? 'blocked' : 'allowed', `${role} ${method} ${url} -> ${res.status}`).toBe(allowed.includes(role) ? 'allowed' : 'blocked');
      expect(res.status, `${role} ${method} ${url}`).toBeLessThan(500);
    }
  });
  it('someone who is not logged in reaches nothing', async () => {
    for (const [method, url] of table) expect((await (request(app) as any)[method](url).send({})).status, url).toBe(401);
  });
  it('records a blocked attempt in the audit log', async () => {
    await (await login('teller')).agent.get('/api/staff/users').expect(403);
    const log = await (await login('auditor')).agent.get('/api/staff/audit?action=access.denied').expect(200);
    expect(log.body[0]).toMatchObject({ action: 'access.denied', role: 'teller', target: 'GET /api/staff/users' });
  });
});

describe('customers cannot reach each other', () => {
  it('hides another customer’s account, statement and money', async () => {
    const [a, b] = [await login('customer'), await login('customer')];
    const [mine, theirs] = [await account(a.id, 100), await account(b.id, 5000)];
    await a.agent.get(`/api/my/accounts/${theirs.id}/entries`).expect(404);
    await a.agent.get(`/api/my/accounts/${theirs.id}/statement.pdf`).expect(404);
    await send(a, theirs, mine, '1000').expect(404);
  });
  it('hides another customer’s complaint', async () => {
    const [a, b] = [await login('customer'), await login('customer')];
    const made = await b.agent.post('/api/complaints').send({ category: 'other', subject: 'My problem', message: 'Private details' }).expect(201);
    await a.agent.get(`/api/complaints/${made.body.id}`).expect(404);
  });
});

describe('login', () => {
  it('locks after 5 wrong passwords, even for the right one', async () => {
    const { email } = await login('customer');
    for (let i = 0; i < 5; i++) await request(app).post('/api/auth/login').send({ email, password: 'wrong' }).expect(401);
    await request(app).post('/api/auth/login').send({ email, password: PASSWORD }).expect(429);
  });
  it('stops a disabled staff member at once, without waiting for logout', async () => {
    const [admin, teller] = [await login('admin'), await login('teller')];
    await teller.agent.get('/api/staff/drawer').expect(200);
    await admin.agent.patch(`/api/staff/users/${teller.id}`).send({ isActive: false }).expect(200);
    await teller.agent.get('/api/staff/drawer').expect(401);
  });
  it('a new sign-up is always a customer, whatever it asks for', async () => {
    await request(app).post('/api/auth/register').send({ fullName: 'Sly User', email: 'sly@test.bank', password: PASSWORD, role: 'admin' }).expect(201);
    const agent = request.agent(app);
    await agent.post('/api/auth/login').send({ email: 'sly@test.bank', password: PASSWORD }).expect(200);
    expect((await agent.get('/api/auth/me')).body.role).toBe('customer');
  });
  it('never sends a password or PIN hash', async () => {
    const admin = await login('admin');
    for (const url of ['/api/auth/me', '/api/staff/users']) expect(JSON.stringify((await admin.agent.get(url)).body)).not.toContain('$2');
  });
});
