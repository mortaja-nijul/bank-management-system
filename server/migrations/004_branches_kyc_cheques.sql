-- Branches, customer papers (KYC) with a nominee, cheques, monthly loan instalments, and a second step at login.

CREATE TABLE branches (
  id       integer PRIMARY KEY,
  name     text NOT NULL UNIQUE,
  district text NOT NULL
);
INSERT INTO branches (id, name, district) VALUES (1, 'Rangpur Main', 'Rangpur'), (2, 'Bogura', 'Bogura'), (3, 'Rajshahi', 'Rajshahi'), (4, 'Dinajpur', 'Dinajpur');
-- A staff member without a branch works for the head office and sees every branch.
ALTER TABLE users ADD COLUMN branch_id integer REFERENCES branches(id),
                  ADD COLUMN totp_secret text,                 -- encrypted; empty = the second step is off
                  ADD COLUMN totp_on boolean NOT NULL DEFAULT false,
                  ADD COLUMN totp_last_step bigint NOT NULL DEFAULT 0;
ALTER TABLE accounts ADD COLUMN branch_id integer NOT NULL DEFAULT 1 REFERENCES branches(id);
CREATE TABLE recovery_codes (
  user_id   integer NOT NULL REFERENCES users(id),
  code_hash text NOT NULL,
  PRIMARY KEY (user_id, code_hash)
);

CREATE TABLE kyc (
  user_id          integer PRIMARY KEY REFERENCES users(id),
  birth_date       date NOT NULL,
  phone            text NOT NULL,
  address          text NOT NULL,
  occupation       text NOT NULL,
  nid_last4        text NOT NULL CHECK (nid_last4 ~ '^\d{4}$'),   -- the full national ID number is never stored
  nominee_name     text NOT NULL,
  nominee_relation text NOT NULL,
  status           text NOT NULL DEFAULT 'submitted' CHECK (status IN ('submitted','approved','declined')),
  note             text,
  reviewed_by      integer REFERENCES users(id),
  updated_at       timestamptz NOT NULL DEFAULT now()
);

CREATE SEQUENCE cheque_number_seq START 1000001;
CREATE TABLE cheque_books (
  id         integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id    integer NOT NULL REFERENCES users(id),
  account_id integer NOT NULL REFERENCES accounts(id),
  leaves     integer NOT NULL CHECK (leaves IN (10, 25)),
  status     text NOT NULL DEFAULT 'requested' CHECK (status IN ('requested','issued','declined')),
  teller_id  integer REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX one_waiting_book ON cheque_books(account_id) WHERE status = 'requested';
CREATE TABLE cheques (
  number         bigint PRIMARY KEY DEFAULT nextval('cheque_number_seq'),
  book_id        integer NOT NULL REFERENCES cheque_books(id),
  account_id     integer NOT NULL REFERENCES accounts(id),
  status         text NOT NULL DEFAULT 'unused' CHECK (status IN ('unused','paid','stopped')),
  told_amount    bigint,                                          -- positive pay: what the customer says the cheque is for
  told_payee     text,
  amount         bigint,
  transaction_id integer REFERENCES transactions(id),
  returned       integer NOT NULL DEFAULT 0,                      -- times it came back without money
  updated_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX cheques_account_idx ON cheques(account_id);
ALTER TABLE transactions DROP CONSTRAINT transactions_kind_check;
ALTER TABLE transactions ADD CONSTRAINT transactions_kind_check CHECK (kind IN
  ('deposit','withdrawal','transfer','loan_disbursement','loan_repayment','card_purchase','card_cash','card_payment','card_charge','card_refund',
   'debit_atm','debit_shop','plan_deposit','plan_payout','interest','tax','excise_duty','payment','payment_return','fee','cheque'));

CREATE TABLE loan_instalments (
  loan_id integer NOT NULL REFERENCES loans(id),
  n       integer NOT NULL,
  due_day date NOT NULL,
  amount  bigint NOT NULL CHECK (amount > 0),
  paid    bigint NOT NULL DEFAULT 0,
  was_late boolean NOT NULL DEFAULT false,                         -- stays true after it is paid: this is the credit history
  PRIMARY KEY (loan_id, n),
  CHECK (paid BETWEEN 0 AND amount)
);
