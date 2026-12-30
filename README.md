<div align="center">

# Bank of North Bengal

**উত্তরের আস্থা · The trust of the north.**

A full bank management system built around real problems reported in Bangladeshi banks. Nine roles, each with its own work and its own limits. Every person, account and taka in it is made up.

<a href="https://bank-of-north-bengal.vercel.app"><img src="https://img.shields.io/badge/Live%20site-Vercel-1D4FA8?style=for-the-badge&logo=vercel&logoColor=white" alt="Live site"></a>
<a href="https://bank-of-north-bengal.mortaja.workers.dev"><img src="https://img.shields.io/badge/Live%20site-Cloudflare-C9651A?style=for-the-badge&logo=cloudflare&logoColor=white" alt="Live site on Cloudflare"></a>
<a href="https://nijul.vercel.app"><img src="https://img.shields.io/badge/Portfolio-16181B?style=for-the-badge&logo=vercel&logoColor=white" alt="Portfolio"></a>

<img src="https://img.shields.io/badge/React-19-20232A?style=for-the-badge&logo=react&logoColor=61DAFB" alt="React 19">
<img src="https://img.shields.io/badge/TypeScript-3178C6?style=for-the-badge&logo=typescript&logoColor=white" alt="TypeScript">
<img src="https://img.shields.io/badge/Tailwind%20CSS-4-0E7490?style=for-the-badge&logo=tailwindcss&logoColor=white" alt="Tailwind CSS 4">
<img src="https://img.shields.io/badge/Node.js-Express%205-2F6B2F?style=for-the-badge&logo=nodedotjs&logoColor=white" alt="Node.js and Express 5">
<img src="https://img.shields.io/badge/PostgreSQL-16-4169E1?style=for-the-badge&logo=postgresql&logoColor=white" alt="PostgreSQL 16">
<img src="https://img.shields.io/badge/Vitest-149%20tests-4D7C0F?style=for-the-badge&logo=vitest&logoColor=white" alt="Vitest">

[![Tests](https://github.com/mortaja-nijul/bank-management-system/actions/workflows/tests.yml/badge.svg)](https://github.com/mortaja-nijul/bank-management-system/actions/workflows/tests.yml)

</div>

---

<p align="center"><img src="docs/pictures/home.png" width="100%" alt="Customer home page: balance, money out each month and latest activity"></p>

| The manager approves | Savings in Bangla, dark colours |
|---|---|
| ![Approvals page with large cash, a loan and a card limit waiting](docs/pictures/approvals.png) | ![Savings page in Bangla with dark colours](docs/pictures/bangla.png) |

<p align="center">
  <img src="docs/pictures/cards.png" width="68%" alt="Cards page with a debit card, its switches and a credit card bill">
  <img src="docs/pictures/phone.png" width="22%" alt="Customer home page on a phone">
</p>

## Try it

Open the [live site](https://bank-of-north-bengal.vercel.app) and press one of the roles. No account is needed. You get your own private bank, and refreshing the page starts it again.

A good first tour:

1. **Ayesha** (customer): send money, or tell the bank about a cheque.
2. **Rafiq** (teller): pay demo cheque `1000001`. Change the amount and it is refused.
3. **Nusrat** (manager): check a customer's papers, then approve the account.
4. **Lubna** (card officer): move the bank 31 days forward and see the bills and instalments.
5. **Mahmuda** (auditor): check that the books are still correct.

## Features

| | |
|---|---|
| **Accounts and transfers** | Four branches, saved recipients, PDF statements and one alert for every transaction |
| **Cash and cheques** | The teller's drawer is counted against the system. A cheque that was changed is refused |
| **Bills and payments** | Bills, recharge, wallets, other banks, Bangla QR and payments on a date |
| **Cards** | Credit cards with a monthly bill, instalments, points and wrong-charge reports. Debit cards with on and off switches |
| **Savings** | Monthly savings (DPS), fixed deposits (FDR), interest and tax |
| **Loans** | Two people must approve. Monthly payments are taken automatically, and there is a credit history |
| **Safety** | Transaction PIN, two-step login, emergency lock, limits, and a risk officer who checks unusual payments |
| **Complaints** | A tracking number and a deadline. Late ones go to the manager by themselves |
| **Look** | English and Bangla, light and dark colours, computer and phone |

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

## How a transfer is made

1. The app sends the amount, the PIN and one unique key for this payment.
2. The server checks the role, the PIN, the emergency lock and the daily limit.
3. A large amount to a new recipient stops here and waits for the risk officer.
4. Inside one database transaction, both accounts are locked, always in the same order, and the balance is checked.
5. A minus and a plus are written to the ledger. If anything fails, nothing is saved.
6. Both customers get an alert. If the same key arrives again, the first result is returned and no money moves.

The ledger can only grow. Nobody can edit or delete a line, not even the admin.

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

## Tech stack

| Layer | Used |
|---|---|
| Front end | React 19, TypeScript, Tailwind CSS 4, Vite, React Router |
| Back end | Node.js 22, Express 5, Zod for input checks |
| Database | PostgreSQL 16 with plain SQL, locks and triggers |
| Login | Sessions, bcrypt, PIN, codes from an authenticator app |
| Tests | Vitest and Supertest, run by GitHub Actions on every push |
| Hosting | Vercel and Cloudflare Workers |

## Project structure

```
.
├── server/
│   ├── app.ts              # connects everything
│   ├── permissions.ts      # which role may do what
│   ├── config.ts           # limits, rates and fees
│   ├── routes/             # one file for each area
│   ├── services/           # the rules: ledger, transfers, cards, loans, cheques...
│   └── migrations/         # database tables, in order
├── client/
│   ├── src/pages/          # one page for each kind of work
│   ├── src/bangla.ts       # every Bangla text
│   └── preview/            # runs the real backend inside the browser
├── tests/                  # 149 tests
└── docs/                   # how it works, real problems, pictures
```

## Run locally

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

## Tests

```bash
docker compose exec db createdb -U bank bank_test
npm test
```

149 tests cover every role against every protected address, money limits, double clicks, transfers at the same moment, stolen passwords, dishonest staff, card bills, savings interest, tax, payments on a date, QR codes, cheques, two-step login, loan schedules and branches. After each money test, the whole ledger is checked again.

## Read more

- [Real problems and how this project handles them](docs/REAL_PROBLEMS.md)
- [How it works, in simple words](docs/HOW_IT_WORKS.md)

## Known limits

One currency. Other banks, wallets, billers and card shops are pretend, and only the last 4 digits of a card are ever made or kept. It does not send SMS or email. A manager reads the customer's papers, but nothing checks a national ID with the government. It is a learning project, not software for a real bank.

## Author

**Khandokar Mortaja Nijul**, Computer Science and Engineering, Daffodil International University

[Portfolio](https://nijul.vercel.app) · [GitHub](https://github.com/mortaja-nijul) · [LinkedIn](https://www.linkedin.com/in/mortaja-nijul-9a5a9b1ba)

## License

[MIT](LICENSE) © 2026 Khandokar Mortaja Nijul

The fonts and libraries keep their own licences, listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
