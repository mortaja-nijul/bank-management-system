-- Debit cards, savings plans, interest and tax, payments to the outside world, and scheduled payments.
-- Nothing here connects to a real network. The OUTSIDE book stands for other banks, wallets, billers and shops.

INSERT INTO accounts (account_number, type, status) VALUES
  ('PLANS', 'internal', 'active'),      -- money that customers keep in DPS and FDR
  ('OUTSIDE', 'internal', 'active'),
  ('INTEREST', 'internal', 'active'),   -- interest the bank pays
  ('TAX', 'internal', 'active'),        -- tax and excise duty kept for the government
  ('FEES', 'internal', 'active');
ALTER TABLE transactions DROP CONSTRAINT transactions_kind_check;
ALTER TABLE transactions ADD CONSTRAINT transactions_kind_check CHECK (kind IN
  ('deposit','withdrawal','transfer','loan_disbursement','loan_repayment','card_purchase','card_cash','card_payment','card_charge','card_refund',
   'debit_atm','debit_shop','plan_deposit','plan_payout','interest','tax','excise_duty','payment','payment_return','fee'));
INSERT INTO services (name) VALUES ('debit_cards'), ('savings_plans'), ('payments');

ALTER TABLE users ADD COLUMN tax_return_number text;                          -- with proof of a tax return, less tax is cut from interest
ALTER TABLE accounts ADD COLUMN accrued_interest numeric(18,4) NOT NULL DEFAULT 0,
                     ADD COLUMN year_high bigint NOT NULL DEFAULT 0;          -- excise duty looks at the highest balance of the year
UPDATE accounts SET year_high = balance;

CREATE TABLE debit_cards (
  id         integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id    integer NOT NULL REFERENCES users(id),
  account_id integer NOT NULL REFERENCES accounts(id),
  last4      text,                                                            -- made when the card officer issues the card
  status     text NOT NULL DEFAULT 'requested' CHECK (status IN ('requested','inactive','active','locked','declined','closed')),
  atm_on     boolean NOT NULL DEFAULT true,
  shop_on    boolean NOT NULL DEFAULT true,
  online_on  boolean NOT NULL DEFAULT false,                                  -- safest choice first
  officer_id integer REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX one_debit_card ON debit_cards(account_id) WHERE status NOT IN ('declined','closed');
CREATE TABLE debit_uses (
  id              integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  card_id         integer NOT NULL REFERENCES debit_cards(id),
  place           text NOT NULL CHECK (place IN ('atm','shop','online')),
  name            text NOT NULL,
  amount          bigint NOT NULL CHECK (amount > 0),
  day             date NOT NULL,
  idempotency_key text NOT NULL,
  transaction_id  integer NOT NULL REFERENCES transactions(id),
  UNIQUE (card_id, idempotency_key)
);

CREATE TABLE savings_plans (
  id             integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id        integer NOT NULL REFERENCES users(id),
  account_id     integer NOT NULL REFERENCES accounts(id),
  kind           text NOT NULL CHECK (kind IN ('dps','fdr')),
  amount         bigint NOT NULL CHECK (amount > 0),                          -- each month for DPS, once for FDR
  months         integer NOT NULL CHECK (months > 0),
  annual_rate    numeric(5,2) NOT NULL,
  held           bigint NOT NULL DEFAULT 0 CHECK (held >= 0),                 -- the customer's money inside the plan now
  months_paid    integer NOT NULL DEFAULT 0,
  missed_in_row  integer NOT NULL DEFAULT 0,
  start_day      date NOT NULL,
  steps          integer NOT NULL DEFAULT 1,                                  -- monthly steps since the start, paid or missed
  next_day       date NOT NULL,
  auto_renew     boolean NOT NULL DEFAULT false,
  renewals       integer NOT NULL DEFAULT 0,
  status         text NOT NULL DEFAULT 'active' CHECK (status IN ('active','matured','closed')),
  interest_paid  bigint NOT NULL DEFAULT 0,
  tax_cut        bigint NOT NULL DEFAULT 0,
  idempotency_key text NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, idempotency_key)
);
CREATE INDEX plans_day_idx ON savings_plans(next_day) WHERE status = 'active';

CREATE TABLE payments (
  id              integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id         integer NOT NULL REFERENCES users(id),
  account_id      integer NOT NULL REFERENCES accounts(id),
  kind            text NOT NULL CHECK (kind IN ('bill','recharge','wallet','bank','qr')),
  network         text CHECK (network IN ('npsb','beftn','rtgs')),
  name            text NOT NULL,                                              -- biller, wallet, shop or bank
  number          text NOT NULL,
  amount          bigint NOT NULL CHECK (amount > 0),
  fee             bigint NOT NULL DEFAULT 0,
  note            text NOT NULL DEFAULT '',
  status          text NOT NULL CHECK (status IN ('completed','processing','under_review','rejected','returned')),
  risk_reasons    text[] NOT NULL DEFAULT '{}',
  day             date NOT NULL,
  ready_day       date,
  decided_by      integer REFERENCES users(id),
  decision_note   text,
  idempotency_key text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, idempotency_key),
  CHECK ((kind = 'bank') = (network IS NOT NULL))
);
CREATE INDEX payments_user_idx ON payments(user_id, id DESC);

CREATE TABLE schedules (
  id          integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id     integer NOT NULL REFERENCES users(id),
  kind        text NOT NULL CHECK (kind IN ('transfer','bill','recharge','wallet','bank')),
  details     jsonb NOT NULL,                                                 -- the same input as paying now
  amount      bigint NOT NULL,
  repeat      text NOT NULL CHECK (repeat IN ('once','week','month')),
  first_day   date NOT NULL,
  runs        integer NOT NULL DEFAULT 0,
  next_day    date NOT NULL,
  status      text NOT NULL DEFAULT 'active' CHECK (status IN ('active','finished','stopped')),
  last_result text NOT NULL DEFAULT '',
  created_at  timestamptz NOT NULL DEFAULT now()
);
