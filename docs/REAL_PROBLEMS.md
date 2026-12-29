# Real problems and how this project handles them

Rows with a number came from news reports about banks in Bangladesh or from Bangladesh Bank. The others are common risks. This demo shows one way to reduce each problem. It does not claim that any bank lacks these protections.

| Problem | What this project does | Where |
|---|---|---|
| Criminals control a customer's phone and send many transfers quickly [1] | Separate PIN. Large amounts to a new recipient, or many quick transfers, wait for a risk officer | `services/transfers.ts` |
| The customer notices too late | An alert for every transaction, and one button that locks all outgoing money | `routes/customer.ts` |
| Whole digital services closed during the December 2026 attacks [2] | One service can be paused with a clear message while the rest keeps working | `services` table |
| Staff took cash without depositing it [3] | Instant alert to the customer, and the drawer is counted against the system | `services/cash.ts` |
| Loans taken through fake accounts by bank staff [4] | The customer applies, an officer checks, a different manager approves, and money goes only to the applicant's account | `services/loans.ts` |
| Complaints not settled in time [5] | Tracking number, a deadline, and late complaints go to the manager automatically | `routes/complaints.ts` |
| Money leaves the sender but does not reach the other account [6] | Both sides are saved together or not at all, and each transfer has one clear status | `services/ledger.ts` |
| Card interest that customers do not expect | The bill shows the minimum and the cost of paying only that. Interest is only on the unpaid part, never on fees or old interest [7] | `services/card-bills.ts` |
| A lost card is used by someone else | One button blocks it at once, with no waiting for a call centre. The new card gets a new number [7] | `services/cards.ts` |
| Someone changes the amount or name on a cheque | The customer tells the bank first. A cheque that does not match is refused, and the customer gets an alert | `services/cheques.ts` |
| A stolen password, or a stolen SIM card that gets SMS codes | Two-step login with a code from an app, not from SMS | `services/two-step.ts` |
| An account is opened with false papers | A manager checks the papers and nominee first. A manager of another branch cannot do it | `routes/profile.ts` |
| A customer hides late payments and borrows again | The officer and the manager see the credit history, and one late loan payment blocks a new credit card | `services/credit-history.ts` |
| A QR code sticker is changed | The checksum and the fixed amount are checked before any money moves | `services/qr.ts` |

## Sources

1. Bonik Barta, "Digital fraudsters take control of phones to steal bank deposits": https://en.bonikbarta.com/business/xw7UoGRcfo2m3zqk
2. Dhaka Tribune, December 2026: https://www.dhakatribune.com/business/428203/over-two-dozen-banks-suspend-or-limit-digital
3. Prothom Alo, an allegation under investigation when reported: https://en.prothomalo.com/bangladesh/crime-and-law/agrani-bank-officials-misappropriate-tk-15m-of-40-customers
4. The Business Standard, an allegation in a court case: https://www.tbsnews.net/bangladesh/biggest-crimes-country-being-committed-banking-sector-hc-465294
5. The Business Standard: https://www.tbsnews.net/economy/banking/complaints-against-banks-surge-while-settlements-dwindle-777466
6. The Business Standard: https://www.tbsnews.net/node/410194
7. Bangladesh Bank, Guidelines on Credit Card Operations of Banks, March 2026: https://bangladeshtradeportal.gov.bd/kcfinder/upload/files/Legal_1774420785.pdf
