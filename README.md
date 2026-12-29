# Bank of North Bengal

**উত্তরের আস্থা · The trust of the north.**

A bank management system built around real problems reported in Bangladeshi banks. Every person, account and taka in it is made up.

**Status:** finished, on computers and phones.

- **Everyday banking:** accounts in four branches, transfers, cash, cheques, bills, recharge, wallets, other banks, Bangla QR and payments on a date
- **Cards and savings:** credit cards, debit cards, monthly savings (DPS) and fixed deposits (FDR)
- **Loans:** a schedule for every month, automatic payments and a credit history
- **Safety:** customer papers with a nominee, two-step login, an emergency lock and a complaint deadline

**Tech:** React, TypeScript, Tailwind CSS, Node.js, Express, PostgreSQL, Vitest

**Also:** English and Bangla, light and dark colours

## Roles

| Role | Can do | Cannot do |
|---|---|---|
| Customer | Own accounts, transfers, bills, savings plans, cards, cheques, loans, papers, complaints, emergency lock | See anyone else's data |
| Teller | Cash from a counted drawer, cheque books, paying cheques | Approve large cash |
| Manager | Check papers, approve accounts, large cash, loans and large card limits; see late complaints | Handle cash, or change an account of another branch |
| Loan officer | Check loan applications and credit history | Pay a loan out |
| Card officer | Give debit cards, check credit card applications and wrong charges | Approve a limit above Tk 2 lakh |
| Support | Answer complaints | See any balance |
| Risk officer | Check suspicious transfers and payments, unlock customers, pause one service | Start a transfer |
| Auditor | Read everything important, check the ledger | Change anything |
| Admin | Manage staff logins | See or move money |

The rules are in one file: [`server/permissions.ts`](server/permissions.ts).

## Credit cards

The card rules follow Bangladesh Bank's [Guidelines on Credit Card Operations of Banks (March 2026)](https://bangladeshtradeportal.gov.bd/kcfinder/upload/files/Legal_1774420785.pdf): who can get a card, the highest limit, at least 14 days to pay, interest only on the unpaid part, one late fee that never grows, cash up to half of the limit, and an answer to a wrong charge within 30 days. Prices such as the interest rate and the late fee are this project's own.

In demo mode the card officer can move the bank's date forward, so a month of bills takes one click.

## Savings, tax and payments

Nothing here connects to a real network. Other banks, wallets, billers and shops are pretend, and the three other banks are made up.

- **Interest** is simple interest, so a customer can check it by hand. Tax is 10% with proof of a tax return and 15% without.
- **Excise duty** is cut once a year from the highest balance. The amounts are in `server/config.ts` and follow news of the 2026-27 budget. They can change every June.
- **Other banks:** NPSB is instant, BEFTN arrives on the next working day, and RTGS is for Tk 1 lakh or more on working days.
- **Safety:** a large first payment to a new wallet or bank waits for the risk officer, just like a transfer inside the bank.
- **Bangla QR** uses the EMVCo format with a checksum, so a changed code is refused.

## Branches, papers and cheques

- **Branches:** Rangpur, Bogura, Rajshahi and Dinajpur. A branch manager sees only the accounts, papers, cash requests and drawers of that branch. Loans and card limits go to any manager.
- **Papers (KYC):** a new account opens only after the manager approves the customer's papers and nominee. Only the last 4 digits of the national ID are kept.
- **Cheques:** from Tk 50,000 the customer must first tell the bank the amount and the name (positive pay). A changed amount or name is refused, and the customer gets an alert. The limit is this project's own.
- **Two-step login:** a code from an authenticator app (TOTP, [RFC 6238](https://www.rfc-editor.org/rfc/rfc6238)). Each code works once. The demo logins cannot switch it on, so create your own customer to try it.
- **Credit history:** real banks ask the central bank's CIB. This one looks only at its own records.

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

## The live demo

- Vercel: https://bank-of-north-bengal.vercel.app
- Cloudflare: https://bank-of-north-bengal.mortaja.workers.dev

The live demo has no server. `npm run build:preview` puts the real backend code and a real PostgreSQL ([PGlite](https://pglite.dev)) inside the page, so every visitor gets a private bank. Refreshing the page starts it again. `vercel.json` holds the settings for Vercel, and `wrangler.jsonc` the ones for Cloudflare.

## Test it

```bash
docker compose exec db createdb -U bank bank_test
npm test
```

149 tests cover every role against every protected address, money limits, double clicks, transfers at the same moment, stolen passwords, dishonest staff, card bills, savings interest, tax, payments on a date, QR codes, cheques, two-step login, loan schedules and branches. After each money test, the whole ledger is checked again.

## Read more

- [Real problems and how this project handles them](docs/REAL_PROBLEMS.md)
- [How it works, in simple words](docs/HOW_IT_WORKS.md)

## Limits of this version

One currency. Other banks, wallets, billers and card shops are pretend, and only the last 4 digits of a card are ever made or kept. It does not send SMS or email. A manager reads the customer's papers, but nothing checks a national ID with the government. It is a learning project, not software for a real bank.
