import { inTransaction, pool } from './db';
import type { User } from './middleware';
import type { Role } from './permissions';
import { today } from './services/calendar';
import { runCardDay } from './services/card-bills';
import { applyForCard, buy, changeCard, openDispute, reviewCard } from './services/cards';
import { issueDebitCard, requestDebitCard } from './services/debit-cards';
import { pay } from './services/payments';
import { openPlan } from './services/savings';
import { addSchedule } from './services/schedules';
import { addMonths } from './services/daily';
import { decideBook, payCheque, requestBook, stopCheque, tellCheque } from './services/cheques';
import { handleCash } from './services/cash';
import { bankAccount, post } from './services/ledger';
import { applyForLoan, decideLoan, reviewLoan } from './services/loans';
import { hash } from './services/security';
import { requestTransfer } from './services/transfers';

const randomUUID = () => crypto.randomUUID();

/** One demo login per role, six months of made-up history, and some work waiting for each role. */
export async function fillDemoData(DEMO_PASSWORD: string, DEMO_PIN: string) {
  const people: [string, string, Role][] = [
    ['Ayesha Rahman', 'customer', 'customer'], ['Tanvir Hasan', 'customer2', 'customer'], ['Rafiq Islam', 'teller', 'teller'],
    ['Nusrat Jahan', 'manager', 'manager'], ['Imran Kabir', 'loan', 'loan_officer'], ['Lubna Haque', 'cards', 'card_officer'], ['Sadia Akter', 'support', 'support'],
    ['Farhan Ahmed', 'risk', 'risk_officer'], ['Mahmuda Begum', 'auditor', 'auditor'], ['Shakil Chowdhury', 'admin', 'admin'],
  ];
  const password = await hash(DEMO_PASSWORD);
  const pin = await hash(DEMO_PIN);

  const id: Record<string, number> = {};
  const account: Record<string, number> = {};

  await inTransaction(async (db) => {
    for (const [name, login, role] of people) {
      id[login] = (await db.query('INSERT INTO users (full_name, email, password_hash, role, is_demo, pin_hash) VALUES ($1, $2, $3, $4, true, $5) RETURNING id',
        [name, `${login}@demo.bank`, password, role, role === 'customer' ? pin : null])).rows[0].id;
    }
    const open = async (user: number, type: string, status = 'active'): Promise<number> =>
      (await db.query('INSERT INTO accounts (user_id, type, status) VALUES ($1, $2, $3) RETURNING id', [user, type, status])).rows[0].id;
    const a = await open(id.customer, 'savings');
    const b = await open(id.customer2, 'savings');
    await open(id.customer2, 'current', 'pending');
    // Two more customers without a demo login, so the staff screens have people to work with.
    for (const [name, login, locked] of [['Rokeya Khatun', 'rokeya', false], ['Jahid Hossain', 'jahid', true]] as const) {
      id[login] = (await db.query(`INSERT INTO users (full_name, email, password_hash, role, pin_hash, digital_locked) VALUES ($1, $2, $3, 'customer', $4, $5) RETURNING id`,
        [name, `${login}@example.com`, await hash(randomUUID()), pin, locked])).rows[0].id;
      account[login] = await open(id[login], 'savings');
    }
    // Two accounts belong to Bogura, so the Rangpur manager cannot change them.
    await db.query('UPDATE accounts SET branch_id = 2 WHERE id = ANY($1)', [[account.rokeya, account.jahid]]);
    await db.query('UPDATE users SET branch_id = 1 WHERE id = ANY($1)', [[id.teller, id.manager]]);
    for (const [login, birthDate, work, nominee, relation, status] of [['customer', '1996-04-14', 'Office job', 'Salma Rahman', 'Mother', 'approved'], ['customer2', '1991-11-02', 'Shop owner', 'Mitu Hasan', 'Husband or wife', 'submitted'], ['rokeya', '1988-07-21', 'Tailor', 'Abdul Khatun', 'Father', 'approved'], ['jahid', '1985-01-30', 'Shop owner', 'Jamal Hossain', 'Brother or sister', 'approved']]) {
      await db.query(`INSERT INTO kyc (user_id, birth_date, phone, address, occupation, nid_last4, nominee_name, nominee_relation, status) VALUES ($1, $2, '01712345678', 'House 12, Station Road, Rangpur', $3, '4521', $4, $5, $6)`, [id[login], birthDate, work, nominee, relation, status]);
    }
    account.customer = a;
    account.customer2 = b;
    const cash = await bankAccount(db, 'CASH');

    // Only this demo script may set old dates. The locks are switched on again before anything is saved.
    for (const table of ['transactions', 'ledger_entries']) await db.query(`ALTER TABLE ${table} DISABLE TRIGGER USER`);
    let n = 0;
    const add = async (kind: 'deposit' | 'withdrawal' | 'transfer', fromId: number, toId: number, takaAmount: number, note: string, daysAgo: number, by: number) => {
      const posted = await post(db, { kind, fromId, toId, amount: takaAmount * 100, note, performedBy: by, key: `seed:${n++}` });
      await db.query(`UPDATE transactions SET created_at = now() - make_interval(days => $2) WHERE id = $1`, [posted.id, daysAgo]);
      await db.query(`UPDATE ledger_entries SET created_at = now() - make_interval(days => $2) WHERE transaction_id = $1`, [posted.id, daysAgo]);
      if (kind === 'transfer') {
        await db.query(`INSERT INTO transfers (from_account_id, to_account_id, amount, note, status, requested_by, idempotency_key, transaction_id, created_at)
                        VALUES ($1, $2, $3, $4, 'completed', $5, $6, $7, now() - make_interval(days => $8))`, [fromId, toId, takaAmount * 100, note, by, `seed:${n}`, posted.id, daysAgo]);
      }
    };
    for (let month = 5; month >= 0; month--) {
      await add('deposit', cash, a, 42000, 'Salary', month * 30 + 25, id.teller);
      await add('deposit', cash, b, 30000 + month * 1000, 'Shop income', month * 30 + 22, id.teller);
      await add('transfer', a, b, 6500 + month * 350, 'House rent share', month * 30 + 18, id.customer);
      await add('withdrawal', a, cash, 12000 + (month % 3) * 2500, 'Monthly expense', month * 30 + 12, id.teller);
      await add('transfer', b, a, 1800 + month * 100, 'Internet and gas bill', month * 30 + 6, id.customer2);
    }
    await add('deposit', cash, account.rokeya, 25000, 'Salary', 24, id.teller);
    await add('deposit', cash, account.jahid, 18000, 'Shop income', 20, id.teller);
    for (const table of ['transactions', 'ledger_entries']) await db.query(`ALTER TABLE ${table} ENABLE TRIGGER USER`);
    await db.query('INSERT INTO beneficiaries (user_id, nickname, account_id) VALUES ($1, $2, $3)', [id.customer, 'Tanvir (rent)', b]);
    await db.query(`INSERT INTO notifications (user_id, message) SELECT id, 'Welcome to Bank of North Bengal. This is a demo: all people and money are made up.' FROM users`);
  });

  // Work waiting for each role. This goes through the same functions as the real app.
  const as = (login: string) => ({ id: id[login] }) as User;
  const numberOf = async (login: string): Promise<string> => (await pool.query('SELECT account_number FROM accounts WHERE id = $1', [account[login]])).rows[0].account_number;
  await pool.query(`INSERT INTO cash_drawers (teller_id, opening_cash, expected, counted, opened_at, closed_at)
                    VALUES ($1, 5000000, 8250000, 8200000, now() - interval '32 hours', now() - interval '24 hours')`, [id.teller]);
  await pool.query('INSERT INTO cash_drawers (teller_id, opening_cash, expected) VALUES ($1, 20000000, 20000000)', [id.teller]);
  await handleCash(as('teller'), { kind: 'deposit', accountNumber: await numberOf('customer2'), amount: 3_500_00, note: 'Shop income' }, randomUUID());
  await handleCash(as('teller'), { kind: 'deposit', accountNumber: await numberOf('customer'), amount: 150_000_00, note: 'Land sale' }, randomUUID());
  await requestTransfer(as('customer'), { fromAccountId: account.customer, toAccountNumber: await numberOf('rokeya'), amount: 45_000_00, note: 'Motorbike' }, randomUUID());
  await applyForLoan(as('customer2'), { accountId: account.customer2, amount: 80_000_00, months: 12, purpose: 'New fridge for the shop' });
  const loan = await applyForLoan(as('rokeya'), { accountId: account.rokeya, amount: 60_000_00, months: 18, purpose: 'Sewing machines' });
  await reviewLoan(as('loan'), loan.id, true, 'Regular salary for 2 years. Papers are complete.');

  // Ayesha's credit card: one bill to pay, some new shopping and one charge she does not know.
  const cardForm = { hasEtin: true, work: 'salaried', monthlyDebt: 0 } as const;
  const first = await applyForCard(as('customer'), { ...cardForm, product: 'teesta', birthDate: '1996-04-14', monthlyIncome: 42_000_00, accountId: account.customer, limit: 80_000_00 });
  await reviewCard(as('cards'), first.id, true, 80_000_00, 'Salary comes to this account every month.');
  const card: number = (await pool.query('SELECT id FROM cards WHERE user_id = $1', [id.customer])).rows[0].id;
  await changeCard(as('customer'), card, 'activate');
  for (const [shop, amount] of [['Naogaon Super Shop', 6_450_00], ['Dinajpur Book Centre', 1_280_00], ['Rajshahi Silk House', 8_900_00]] as const) await buy(as('customer'), card, shop, amount, randomUUID());
  await pool.query('UPDATE cards SET next_bill_day = $2 WHERE id = $1', [card, await today(pool)]);
  await inTransaction(async (db) => runCardDay(db, await today(db)));
  await buy(as('customer'), card, 'Rangpur Shataranji Shop', 12_000_00, randomUUID());
  const unknown = await buy(as('customer'), card, 'Unknown Online Shop', 2_350_00, randomUUID());
  await openDispute(as('customer'), card, unknown.id, 'I never bought anything from this shop.');
  // Two applications: a small one for the card officer and a large one for the manager.
  await applyForCard(as('customer2'), { ...cardForm, work: 'business', product: 'teesta', birthDate: '1991-11-02', monthlyIncome: 35_000_00, accountId: account.customer2, limit: 60_000_00 });
  const large = await applyForCard(as('rokeya'), { ...cardForm, product: 'barendra', birthDate: '1988-07-21', monthlyIncome: 120_000_00, accountId: account.rokeya, limit: 300_000_00 });
  await reviewCard(as('cards'), large.id, true, 300_000_00, 'Salary certificate and tax papers checked.');

  // Savings, payments and debit cards.
  await openPlan(as('customer'), { kind: 'dps', accountId: account.customer, amount: 2_000_00, months: 36, autoRenew: false }, randomUUID());
  await openPlan(as('customer2'), { kind: 'fdr', accountId: account.customer2, amount: 50_000_00, months: 3, autoRenew: true }, randomUUID());
  const bill = { accountId: account.customer, kind: 'bill', name: 'Electricity', number: '40127788', amount: 1_340_00, note: '' } as const;
  await pay(as('customer'), bill, randomUUID());
  await pay(as('customer'), { accountId: account.customer, kind: 'recharge', name: 'Prepaid', number: '01712345678', amount: 199_00, note: '' }, randomUUID());
  await pay(as('customer'), { accountId: account.customer, kind: 'bank', network: 'beftn', name: 'Karatoa Bank', number: '1234567890', amount: 5_000_00, note: '' }, randomUUID());
  await addSchedule(pool, id.customer, 'bill', bill, 'month', addMonths(await today(pool), 1));
  await pay(as('customer2'), { accountId: account.customer2, kind: 'wallet', name: 'Mobile wallet', number: '01912345678', amount: 25_000_00, note: 'New phone' }, randomUUID());
  const debit = await requestDebitCard(as('customer'), account.customer);
  await issueDebitCard(as('cards'), debit.id, true);
  await pool.query(`UPDATE debit_cards SET status = 'active' WHERE id = $1`, [debit.id]);
  await requestDebitCard(as('customer2'), account.customer2);

  // A running loan and some cheques. Cheque 1000001 can be tried at the teller's desk.
  const running = await applyForLoan(as('customer'), { accountId: account.customer, amount: 60_000_00, months: 12, purpose: 'Laptop for work' });
  await reviewLoan(as('loan'), running.id, true, 'Regular salary and no late payments.');
  await decideLoan(as('manager'), running.id, true);
  const [ayesha, tanvir] = [await requestBook(as('customer'), account.customer, 10), await requestBook(as('customer2'), account.customer2, 10)];
  await decideBook(as('teller'), ayesha.id, true);
  await decideBook(as('teller'), tanvir.id, true);
  const [told, , stopped] = (await pool.query('SELECT number FROM cheques WHERE book_id = $1 ORDER BY number', [ayesha.id])).rows;
  await tellCheque(as('customer'), told.number, 60_000_00, 'Tanvir Hasan');
  await stopCheque(as('customer'), stopped.number);
  const bounced = (await pool.query('SELECT min(number)::bigint AS number FROM cheques WHERE book_id = $1', [tanvir.id])).rows[0].number;
  await tellCheque(as('customer2'), bounced, 500_000_00, 'Ayesha Rahman');
  await payCheque(as('teller'), { number: bounced, amount: 500_000_00, toAccountNumber: await numberOf('customer') }).catch(() => {}); // comes back: not enough balance
  await requestBook(as('rokeya'), account.rokeya, 25);

  const complain = async (login: string, category: string, subject: string, message: string, dueInHours: number) => {
    const complaint = (await pool.query(
      `INSERT INTO complaints (user_id, category, subject, due_at, created_at) VALUES ($1, $2, $3, now() + make_interval(hours => $4), now() - interval '30 hours') RETURNING id`,
      [id[login], category, subject, dueInHours])).rows[0].id;
    await pool.query('INSERT INTO complaint_messages (complaint_id, author_id, body) VALUES ($1, $2, $3)', [complaint, id[login], message]);
  };
  await complain('jahid', 'unauthorised_transaction', 'Someone tried to use my account', 'I got a login alert at night. I have locked my account. Please check it.', -6);
  await complain('customer2', 'cash_deposit', 'Deposit slip shows the wrong date', 'The money arrived, but the date on my paper slip is wrong.', 42);
  for (let i = 0; i < 6; i++) {
    await pool.query(`INSERT INTO login_events (user_id, email, success, ip, device, created_at) VALUES ($1, 'jahid@example.com', false, $2, 'Unknown phone', now() - make_interval(mins => $3))`,
      [id.jahid, `203.0.113.${10 + i}`, 600 + i]);
  }
}
