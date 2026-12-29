-- Credit cards. The bill, interest and limit rules follow Bangladesh Bank's "Guidelines on Credit Card Operations of Banks" (15 March 2026).

ALTER TABLE users DROP CONSTRAINT users_role_check;
ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN ('customer','teller','manager','loan_officer','card_officer','support','risk_officer','auditor','admin','system'));
-- Work that no person does, such as adding interest, is written under this name. It can never log in.
INSERT INTO users (full_name, email, password_hash, role, is_active) VALUES ('Automatic work', 'system@bank.internal', '-', 'system', false);

-- CARDS: money that card holders owe the bank. MERCHANTS: money paid to shops. CARD_INCOME: interest and fees.
INSERT INTO accounts (account_number, type, status) VALUES ('CARDS', 'internal', 'active'), ('MERCHANTS', 'internal', 'active'), ('CARD_INCOME', 'internal', 'active');
ALTER TABLE transactions DROP CONSTRAINT transactions_kind_check;
ALTER TABLE transactions ADD CONSTRAINT transactions_kind_check CHECK (kind IN
  ('deposit','withdrawal','transfer','loan_disbursement','loan_repayment','card_purchase','card_cash','card_payment','card_charge','card_refund'));
INSERT INTO services (name) VALUES ('cards');

-- The bank's calendar. Bills and due dates follow it. A demo bank can move it forward to show what happens next month.
CREATE TABLE bank_calendar (
  only_row    boolean PRIMARY KEY DEFAULT true CHECK (only_row),
  offset_days integer NOT NULL DEFAULT 0,
  last_day    date NOT NULL DEFAULT (now() AT TIME ZONE 'Asia/Dhaka')::date   -- the last day whose work is finished
);
INSERT INTO bank_calendar DEFAULT VALUES;

CREATE TABLE card_applications (
  id              integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id         integer NOT NULL REFERENCES users(id),
  account_id      integer NOT NULL REFERENCES accounts(id),
  product         text NOT NULL,
  birth_date      date NOT NULL,
  work            text NOT NULL CHECK (work IN ('salaried','business','professional')),
  monthly_income  bigint NOT NULL,
  monthly_debt    bigint NOT NULL,
  requested_limit bigint NOT NULL CHECK (requested_limit > 0),
  approved_limit  bigint,
  status          text NOT NULL DEFAULT 'submitted' CHECK (status IN ('submitted','recommended','approved','declined')),
  officer_id      integer REFERENCES users(id),
  officer_note    text,
  manager_id      integer REFERENCES users(id),
  created_at      timestamptz NOT NULL DEFAULT now(),
  CHECK (manager_id IS NULL OR manager_id IS DISTINCT FROM officer_id)
);
CREATE UNIQUE INDEX one_open_card_application ON card_applications(user_id) WHERE status IN ('submitted','recommended');

CREATE TABLE cards (
  id               integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id          integer NOT NULL REFERENCES users(id),
  account_id       integer NOT NULL REFERENCES accounts(id),    -- bills are paid from this account
  product          text NOT NULL,
  last4            text NOT NULL,                               -- the full number is never stored
  status           text NOT NULL DEFAULT 'inactive' CHECK (status IN ('inactive','active','locked','closed')),
  credit_limit     bigint NOT NULL CHECK (credit_limit > 0),
  annual_rate      integer NOT NULL CHECK (annual_rate BETWEEN 0 AND 25),  -- the central bank's cap is 25%
  balance          bigint NOT NULL DEFAULT 0,                   -- what the customer owes; below zero = paid too much
  unpaid_charges   bigint NOT NULL DEFAULT 0 CHECK (unpaid_charges >= 0),  -- fees and interest; these never earn more interest
  interest_bearing bigint NOT NULL DEFAULT 0 CHECK (interest_bearing >= 0),
  new_cash         bigint NOT NULL DEFAULT 0,                   -- cash taken since the last bill
  cash_owed        bigint NOT NULL DEFAULT 0,
  accrued_interest numeric(18,4) NOT NULL DEFAULT 0,
  points           integer NOT NULL DEFAULT 0 CHECK (points >= 0),
  autopay          text NOT NULL DEFAULT 'off' CHECK (autopay IN ('off','minimum','full')),
  next_bill_day    date NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  CHECK (balance <= credit_limit * 2)
);
CREATE INDEX cards_user_idx ON cards(user_id);

CREATE TABLE card_bills (
  id           integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  card_id      integer NOT NULL REFERENCES cards(id),
  bill_day     date NOT NULL,
  due_day      date NOT NULL,
  opening      bigint NOT NULL,
  spent        bigint NOT NULL,
  paid_before  bigint NOT NULL,
  charges      bigint NOT NULL,
  total_due    bigint NOT NULL,
  minimum_due  bigint NOT NULL,
  paid         bigint NOT NULL DEFAULT 0,
  status       text NOT NULL DEFAULT 'open' CHECK (status IN ('open','paid','part_paid','overdue')),
  UNIQUE (card_id, bill_day)
);

CREATE TABLE card_entries (
  id             integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  card_id        integer NOT NULL REFERENCES cards(id),
  kind           text NOT NULL CHECK (kind IN ('purchase','cash','payment','interest','late_fee','refund','points')),
  amount         bigint NOT NULL,                              -- plus = owes more, minus = owes less
  description    text NOT NULL,
  day            date NOT NULL,
  bill_id        integer REFERENCES card_bills(id),
  transaction_id integer NOT NULL REFERENCES transactions(id),
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX card_entries_idx ON card_entries(card_id, id DESC);

CREATE TABLE card_instalments (
  id        integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  card_id   integer NOT NULL REFERENCES cards(id),
  entry_id  integer NOT NULL UNIQUE REFERENCES card_entries(id),
  principal bigint NOT NULL,
  months    integer NOT NULL CHECK (months IN (3, 6, 12)),
  monthly   bigint NOT NULL,
  not_billed bigint NOT NULL CHECK (not_billed >= 0)
);

CREATE TABLE card_disputes (
  id         integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  entry_id   integer NOT NULL UNIQUE REFERENCES card_entries(id),
  reason     text NOT NULL,
  status     text NOT NULL DEFAULT 'open' CHECK (status IN ('open','accepted','rejected')),
  answer     text,
  officer_id integer REFERENCES users(id),
  answer_by  date NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
