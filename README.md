# Bank Management System

A role-based banking system built around real problems reported in Bangladeshi banks. Every person, account and taka in it is made up.

**Status:** the backend and the computer screens work. Phone screens, the live website and more tests come next.

**Tech:** React, TypeScript, Tailwind CSS, Node.js, Express, PostgreSQL, Vitest

**Also:** English and Bangla, light and dark colours

## Roles

| Role | Can do | Cannot do |
|---|---|---|
| Customer | Own accounts, transfers, loans, complaints, emergency lock | See anyone else's data |
| Teller | Cash deposits and withdrawals from a counted drawer | Approve large cash |
| Manager | Approve accounts, large cash and loans; see late complaints | Handle cash |
| Loan officer | Check loan applications | Pay a loan out |
| Support | Answer complaints | See any balance |
| Risk officer | Check suspicious transfers, unlock customers, pause one service | Start a transfer |
| Auditor | Read everything important, check the ledger | Change anything |
| Admin | Manage staff logins | See or move money |

The rules are in one file: [`server/permissions.ts`](server/permissions.ts).

## Run it

Needs Node.js 22 and Docker (or your own PostgreSQL 16).

```bash
docker compose up -d
npm install
cp .env.example .env
npm run db:seed
npm run dev        # the bank server, keep it running
npm run dev:web    # the web pages, in a second terminal
```

Open http://localhost:5173 and click one of the demo roles.

## Test it

```bash
docker compose exec db createdb -U bank bank_test
npm test
```

48 tests cover every role against every protected address, money limits, double clicks, transfers at the same moment, stolen passwords and dishonest staff. After each money test, the whole ledger is checked again.

## Read more

- [Real problems and how this project handles them](docs/REAL_PROBLEMS.md)
- [How it works, in simple words](docs/HOW_IT_WORKS.md)

## Limits of this version

One branch, one currency, and transfers only inside this bank. It does not send SMS or email, and it does not check national IDs. It is a learning project, not software for a real bank.
