# How it works, in simple words

Read this next to the code. You should be able to explain each part without looking.

## The path of one request

`app.ts` receives it → `loadUser` finds who is logged in → `allow('...')` checks the role → the route checks the input → a service does the work → the database saves it.

## Six ideas to understand

1. **Money is a whole number.** We store paisa, not taka. In JavaScript `0.1 + 0.2` is not exactly `0.3`, so decimals can lose money.
2. **All or nothing.** `inTransaction()` in `db.ts` runs every step together. If the second step fails, the first one is undone.
3. **Locking.** Two transfers of 800 arrive when the balance is 1,000. `FOR UPDATE` in `ledger.ts` makes the second one wait, and then it sees only 200.
4. **Always lock in the same order.** If A→B locks A first and B→A locks B first, each waits for the other forever. That is a deadlock. We sort by id, so it cannot happen here.
5. **Idempotency key.** The app sends a unique key with each payment. If the customer clicks twice, the same key arrives twice, and the second one gets the first result back.
6. **Double-entry ledger.** Every transaction writes a minus and a plus. All entries added together must be zero. `checkLedger()` proves it.

## How a card bill works

1. You shop. Nothing is taken from your account. You owe the bank.
2. Once a month `makeBill()` adds it up. You have at least 14 days to pay.
3. The day after the due day, `judge()` looks at what you paid. All of it: no interest. At least the minimum: interest on the rest. Less than the minimum: interest and one late fee.
4. `runCardDay()` runs once for each day. If the server was off for three days, `catchUp()` does those three days in order.

Money you pay goes to fees first, then the old part that costs interest, then the rest of the bill, and new cash last.

**A bug worth telling in an interview.** A refund for a wrong charge first counted as paying the open bill, and it also stopped the interest on a cash advance. All tests passed, but the numbers on the screen looked wrong when checked by hand. The fix is in `decideDispute()`, and a new test now covers it.

## How the newer parts work

- **Bank day.** `catchUp()` in `calendar.ts` runs each missed day in order: savings, payments, loans, cards. Each step is saved with the day, so nothing runs twice.
- **DPS.** Each month's money earns interest for the months it stays: 36 months for the first, 1 for the last. That adds up to n × (n + 1) / 2 months.
- **Loan schedule.** `instalments()` divides the total into months, and the last month takes the small rest. A payment fills the oldest open month first. If the balance is too small, the month is marked late, and the bank tries again each day.
- **Cheques.** The cheque row is locked while it is paid, so two counters cannot pay it twice. If the bank refuses it, the alert to the customer is saved first, and only then does the teller see the error.
- **Two-step login.** The phone and the bank share a secret key. Both mix it with the current half minute and get the same 6 digits. The bank remembers the last half minute used, so a seen code is useless. After the password alone, the session can do nothing.
- **Bangla QR.** The code is a line of small fields: number, length, value. The last field is a checksum, so one changed letter is noticed.

## Interview questions

**How do you stop a bill from being made twice?** The bank's calendar row is locked, and it remembers the last finished day. A second server waits, then sees there is nothing left to do.

**Why not check the balance and then subtract it?** Another request can spend the money between the check and the subtraction. We lock the account first.

**How do roles work?** `permissions.ts` lists which roles have each permission. Every route asks for one. Anything not listed is refused with 403, and the attempt is logged.

**Why can a teller not approve large cash?** One person should not both ask and approve. This is called maker-checker, or separation of duties.

**How do you stop someone reading another customer's account?** Every query includes the logged-in user's id. Someone else's account returns 404, as if it did not exist.

**Why sessions and not JWT?** A session can be stopped at once. When an admin disables a staff member, the next request already fails.

**How do you know the tests are useful?** We broke the code on purpose: removed the lock, and gave a teller the wrong permission. The tests failed both times. We did the same with cheques, two-step login, branches and loans.

**The password is right. Why not log in and hide the pages?** Hiding is not security. Until the code is right, the session holds only `waitingUserId`, and every address answers 401.

**Why is the two-step secret encrypted and not hashed, like a password?** The bank must read it again to work out the code. A hash cannot be read back. The key for the encryption is not in the database.

**How does a branch manager stay in one branch?** The branch is part of the SQL query. Another branch's account returns 404, even if someone types its number in the address.

**What would you improve?** Real SMS and email, a passkey login, a check of national IDs, and a load test.

## Try it yourself

1. Change `newRecipientLimit` in `config.ts` and see which test fails.
2. Remove `FOR UPDATE` in `ledger.ts`, run the tests, then put it back.
3. Add a new permission and give it to one role.
