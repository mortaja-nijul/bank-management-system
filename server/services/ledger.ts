import type { Db } from '../db';
import { AppError, conflict } from '../errors';

export type Account = { id: number; account_number: string; user_id: number | null; type: string; status: string; balance: number };
type Posting = {
  kind: 'deposit' | 'withdrawal' | 'transfer' | 'loan_disbursement' | 'loan_repayment' | 'card_purchase' | 'card_cash' | 'card_payment' | 'card_charge' | 'card_refund'
    | 'debit_atm' | 'debit_shop' | 'plan_deposit' | 'plan_payout' | 'interest' | 'tax' | 'excise_duty' | 'payment' | 'payment_return' | 'fee' | 'cheque';
  fromId: number; toId: number; amount: number; note?: string; performedBy: number; key: string;
};

/**
 * Locks the customer accounts so that no other request can change them until we finish.
 * They are always locked in id order. Without that, A->B and B->A could wait for each other forever.
 */
export async function lockAccounts(db: Db, ids: number[]): Promise<Map<number, Account>> {
  const found = await db.query<Account>(
    `SELECT id, account_number, user_id, type, status, balance FROM accounts
     WHERE id = ANY($1) AND type <> 'internal' ORDER BY id FOR UPDATE`, [ids]);
  return new Map(found.rows.map((a) => [a.id, a]));
}

export async function bankAccount(db: Db, name: 'CASH' | 'LOANS' | 'CARDS' | 'MERCHANTS' | 'CARD_INCOME' | 'PLANS' | 'OUTSIDE' | 'INTEREST' | 'TAX' | 'FEES'): Promise<number> {
  return (await db.query('SELECT id FROM accounts WHERE account_number = $1', [name])).rows[0].id;
}

/**
 * The only function in the project that moves money.
 * It must run inside inTransaction(), so a failure at any step undoes every step.
 */
export async function post(db: Db, p: Posting): Promise<{ id: number; balances: Map<number, number> }> {
  const accounts = await lockAccounts(db, [p.fromId, p.toId]);
  for (const account of accounts.values()) {
    if (account.status !== 'active') throw conflict(`Account ending ${account.account_number.slice(-4)} is ${account.status}.`);
  }
  const from = accounts.get(p.fromId);
  if (from && from.balance < p.amount) throw new AppError(422, 'There is not enough balance.');

  const saved = await db.query(
    `INSERT INTO transactions (kind, from_account_id, to_account_id, amount, note, performed_by, idempotency_key)
     VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
    [p.kind, p.fromId, p.toId, p.amount, p.note ?? '', p.performedBy, p.key]);
  const id: number = saved.rows[0].id;

  // Two entries: minus on one side, plus on the other.
  const balances = new Map<number, number>();
  for (const [accountId, change] of [[p.fromId, -p.amount], [p.toId, p.amount]]) {
    let after: number | null = null;
    if (accounts.has(accountId)) {
      const updated = await db.query('UPDATE accounts SET balance = balance + $1, year_high = greatest(year_high, balance + $1) WHERE id = $2 RETURNING balance', [change, accountId]);
      after = updated.rows[0].balance as number;
      balances.set(accountId, after);
    }
    await db.query('INSERT INTO ledger_entries (transaction_id, account_id, amount, balance_after) VALUES ($1, $2, $3, $4)', [id, accountId, change, after]);
  }
  return { id, balances };
}

/** Proves the books are right. Every list should be empty and the total should be zero. */
export async function checkLedger(db: Db) {
  const total = await db.query('SELECT coalesce(sum(amount), 0)::bigint AS total FROM ledger_entries');
  const wrongBalances = await db.query(
    `SELECT a.account_number, a.balance, coalesce(sum(e.amount), 0)::bigint AS ledger_balance
     FROM accounts a LEFT JOIN ledger_entries e ON e.account_id = a.id
     WHERE a.type <> 'internal' GROUP BY a.id HAVING a.balance <> coalesce(sum(e.amount), 0)`);
  const wrongTransactions = await db.query(
    `SELECT t.id FROM transactions t LEFT JOIN ledger_entries e ON e.transaction_id = t.id
     GROUP BY t.id HAVING count(e.id) <> 2 OR sum(e.amount) <> 0 OR max(e.amount) <> t.amount`);
  // What card holders owe must match both the card history and the bank's CARDS book.
  const cards = (await db.query(
    `SELECT (SELECT coalesce(sum(balance), 0)::bigint FROM cards) AS owed, (SELECT coalesce(sum(amount), 0)::bigint FROM card_entries) AS history,
            (SELECT coalesce(-sum(e.amount), 0)::bigint FROM ledger_entries e JOIN accounts a ON a.id = e.account_id WHERE a.account_number = 'CARDS') AS book`)).rows[0];
  const cardsMatch = cards.owed === cards.history && cards.owed === cards.book;
  // Money inside DPS and FDR plans must match the bank's PLANS book.
  const plans = (await db.query(
    `SELECT (SELECT coalesce(sum(held), 0)::bigint FROM savings_plans) AS held,
            (SELECT coalesce(sum(e.amount), 0)::bigint FROM ledger_entries e JOIN accounts a ON a.id = e.account_id WHERE a.account_number = 'PLANS') AS book`)).rows[0];
  const plansMatch = plans.held === plans.book;
  return {
    ok: total.rows[0].total === 0 && !wrongBalances.rowCount && !wrongTransactions.rowCount && cardsMatch && plansMatch, cardsMatch, plansMatch, cardsOwed: cards.owed,
    total: total.rows[0].total, wrongBalances: wrongBalances.rows, wrongTransactions: wrongTransactions.rows,
  };
}
