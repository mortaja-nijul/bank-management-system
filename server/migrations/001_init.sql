-- All money is stored in paisa (1 taka = 100 paisa) as whole numbers, never as decimals.

CREATE TABLE users (
  id               integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  full_name        text NOT NULL,
  email            text NOT NULL UNIQUE,
  password_hash    text NOT NULL,
  role             text NOT NULL CHECK (role IN ('customer','teller','manager','loan_officer','support','risk_officer','auditor','admin')),
  is_active        boolean NOT NULL DEFAULT true,
  is_demo          boolean NOT NULL DEFAULT false,
  pin_hash         text,                              -- transaction PIN, separate from the password
  pin_failures     integer NOT NULL DEFAULT 0,
  pin_locked_until timestamptz,
  digital_locked   boolean NOT NULL DEFAULT false,    -- the customer's emergency lock
  created_at       timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE login_events (
  id         integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id    integer REFERENCES users(id),
  email      text NOT NULL,
  success    boolean NOT NULL,
  ip         text NOT NULL,
  device     text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX login_events_idx ON login_events(email, created_at);

CREATE SEQUENCE account_number_seq START 1000000001;
CREATE TABLE accounts (
  id             integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_number text NOT NULL UNIQUE DEFAULT nextval('account_number_seq')::text,
  user_id        integer REFERENCES users(id),
  type           text NOT NULL CHECK (type IN ('savings','current','internal')),
  status         text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','active','frozen','closed')),
  balance        bigint NOT NULL DEFAULT 0 CHECK (balance >= 0),
  created_at     timestamptz NOT NULL DEFAULT now(),
  CHECK ((type = 'internal') = (user_id IS NULL))
);
CREATE INDEX accounts_user_idx ON accounts(user_id);

-- The bank's own books. Every transaction moves money between two accounts, so all entries together add up to zero.
INSERT INTO accounts (account_number, type, status) VALUES ('CASH', 'internal', 'active'), ('LOANS', 'internal', 'active');

CREATE TABLE transactions (
  id              integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  kind            text NOT NULL CHECK (kind IN ('deposit','withdrawal','transfer','loan_disbursement','loan_repayment')),
  from_account_id integer NOT NULL REFERENCES accounts(id),
  to_account_id   integer NOT NULL REFERENCES accounts(id),
  amount          bigint NOT NULL CHECK (amount > 0),
  note            text NOT NULL DEFAULT '',
  performed_by    integer NOT NULL REFERENCES users(id),
  idempotency_key text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  CHECK (from_account_id <> to_account_id),
  UNIQUE (performed_by, idempotency_key)
);

CREATE TABLE ledger_entries (
  id             integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  transaction_id integer NOT NULL REFERENCES transactions(id),
  account_id     integer NOT NULL REFERENCES accounts(id),
  amount         bigint NOT NULL,        -- plus = money in, minus = money out
  balance_after  bigint,                 -- empty for the bank's own books
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ledger_account_idx ON ledger_entries(account_id, id DESC);

-- Every transfer has one clear status, so a customer never has to guess where the money is.
CREATE TABLE transfers (
  id              integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  from_account_id integer NOT NULL REFERENCES accounts(id),
  to_account_id   integer NOT NULL REFERENCES accounts(id),
  amount          bigint NOT NULL CHECK (amount > 0),
  note            text NOT NULL DEFAULT '',
  status          text NOT NULL CHECK (status IN ('completed','under_review','rejected')),
  risk_reasons    text[] NOT NULL DEFAULT '{}',
  requested_by    integer NOT NULL REFERENCES users(id),
  idempotency_key text NOT NULL,
  transaction_id  integer REFERENCES transactions(id),
  decided_by      integer REFERENCES users(id),
  decision_note   text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  decided_at      timestamptz,
  UNIQUE (requested_by, idempotency_key)
);
CREATE INDEX transfers_from_idx ON transfers(from_account_id, created_at);

-- A teller opens a cash drawer, works from it, then counts it. Missing cash shows up the same day.
CREATE TABLE cash_drawers (
  id           integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  teller_id    integer NOT NULL REFERENCES users(id),
  opening_cash bigint NOT NULL CHECK (opening_cash >= 0),
  expected     bigint NOT NULL CHECK (expected >= 0),
  counted      bigint,
  opened_at    timestamptz NOT NULL DEFAULT now(),
  closed_at    timestamptz,
  reviewed_by  integer REFERENCES users(id),
  review_note  text
);
CREATE UNIQUE INDEX one_open_drawer ON cash_drawers(teller_id) WHERE closed_at IS NULL;

CREATE TABLE cash_requests (
  id              integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  kind            text NOT NULL CHECK (kind IN ('deposit','withdrawal')),
  account_id      integer NOT NULL REFERENCES accounts(id),
  amount          bigint NOT NULL CHECK (amount > 0),
  note            text NOT NULL DEFAULT '',
  status          text NOT NULL CHECK (status IN ('completed','pending','rejected')),
  drawer_id       integer NOT NULL REFERENCES cash_drawers(id),
  requested_by    integer NOT NULL REFERENCES users(id),
  idempotency_key text NOT NULL,
  transaction_id  integer REFERENCES transactions(id),
  decided_by      integer REFERENCES users(id),
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (requested_by, idempotency_key),
  CHECK (decided_by IS NULL OR decided_by <> requested_by)
);

CREATE TABLE loans (
  id            integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id       integer NOT NULL REFERENCES users(id),
  account_id    integer NOT NULL REFERENCES accounts(id),
  principal     bigint NOT NULL CHECK (principal > 0),
  months        integer NOT NULL CHECK (months BETWEEN 3 AND 60),
  annual_rate   integer NOT NULL,
  total_payable bigint NOT NULL,
  outstanding   bigint NOT NULL CHECK (outstanding >= 0),
  purpose       text NOT NULL,
  status        text NOT NULL DEFAULT 'submitted' CHECK (status IN ('submitted','recommended','active','declined','repaid')),
  officer_id    integer REFERENCES users(id),
  officer_note  text,
  manager_id    integer REFERENCES users(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  CHECK (manager_id IS NULL OR manager_id IS DISTINCT FROM officer_id)
);
CREATE UNIQUE INDEX one_open_loan ON loans(user_id) WHERE status IN ('submitted','recommended','active');

CREATE TABLE beneficiaries (
  id         integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id    integer NOT NULL REFERENCES users(id),
  nickname   text NOT NULL,
  account_id integer NOT NULL REFERENCES accounts(id),
  UNIQUE (user_id, account_id)
);

CREATE TABLE notifications (
  id         integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id    integer NOT NULL REFERENCES users(id),
  message    text NOT NULL,
  is_read    boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX notifications_user_idx ON notifications(user_id, id DESC);

-- Each complaint has a deadline. Past the deadline it goes to the manager by itself.
CREATE TABLE complaints (
  id             integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id        integer NOT NULL REFERENCES users(id),
  category       text NOT NULL CHECK (category IN ('unauthorised_transaction','transfer_problem','cash_deposit','loan','account','other')),
  subject        text NOT NULL,
  transaction_id integer REFERENCES transactions(id),
  status         text NOT NULL DEFAULT 'open' CHECK (status IN ('open','in_progress','resolved')),
  assigned_to    integer REFERENCES users(id),
  due_at         timestamptz NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  resolved_at    timestamptz
);
CREATE TABLE complaint_messages (
  id           integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  complaint_id integer NOT NULL REFERENCES complaints(id),
  author_id    integer NOT NULL REFERENCES users(id),
  body         text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now()
);

-- One service can be paused during an attack without closing the whole bank.
CREATE TABLE services (
  name       text PRIMARY KEY,
  is_active  boolean NOT NULL DEFAULT true,
  message    text NOT NULL DEFAULT '',
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO services (name) VALUES ('transfers'), ('loan_applications'), ('new_accounts');

CREATE TABLE audit_log (
  id         integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor_id   integer REFERENCES users(id),
  action     text NOT NULL,
  target     text NOT NULL DEFAULT '',
  details    jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Money history and the audit log can grow, but nobody can edit or delete them through the app.
CREATE FUNCTION block_changes() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION '% is append-only', TG_TABLE_NAME; END $$;
CREATE TRIGGER transactions_locked BEFORE UPDATE OR DELETE ON transactions FOR EACH ROW EXECUTE FUNCTION block_changes();
CREATE TRIGGER ledger_locked BEFORE UPDATE OR DELETE ON ledger_entries FOR EACH ROW EXECUTE FUNCTION block_changes();
CREATE TRIGGER audit_locked BEFORE UPDATE OR DELETE ON audit_log FOR EACH ROW EXECUTE FUNCTION block_changes();

CREATE TABLE session (sid varchar NOT NULL PRIMARY KEY, sess json NOT NULL, expire timestamp(6) NOT NULL);
CREATE INDEX session_expire_idx ON session(expire);
