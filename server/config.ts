import 'dotenv/config';

const isTest = process.env.NODE_ENV === 'test';
const isProduction = process.env.NODE_ENV === 'production';

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is missing. Copy .env.example to .env first.`);
  return value;
}

export const config = {
  isProduction,
  isTest,
  databaseUrl: required(isTest ? 'TEST_DATABASE_URL' : 'DATABASE_URL'),
  sessionSecret: required('SESSION_SECRET'),
  port: Number(process.env.PORT ?? 4000),
  hashRounds: Number(process.env.HASH_ROUNDS ?? 12), // how slow it is to guess a password; tests use a lower number
  demoMode: process.env.DEMO_MODE === 'true',
};

if (isProduction && config.sessionSecret.startsWith('change-me')) throw new Error('Set a real SESSION_SECRET in production.');

/** This demo bank's own rules. Money is in paisa. */
export const rules = {
  transferLimit: 100_000_00,       // one transfer
  dailyTransferLimit: 300_000_00,  // all transfers from one account in one day
  newRecipientLimit: 20_000_00,    // total to a new recipient in 24 hours before a person must check it
  rapidTransfers: 3,               // this many transfers in 10 minutes makes the next one wait for a check
  cashApprovalLimit: 100_000_00,   // cash above this needs a manager
  loanMin: 5_000_00,
  loanMax: 1_000_000_00,
  loanAnnualRate: 9,               // flat rate, percent
  cardOfficerLimit: 200_000_00,    // a higher card limit also needs the manager
  cardUnsecuredCap: 2_000_000_00,  // central bank: Tk 20 lakh without security, all cards together
  cardDebtShare: 50,               // monthly debt may use up to this percent of income
  cardIncomeMultiple: 3,           // limit up to this many months of income
  cardMinimumPercent: 5,
  cardMinimumDue: 500_00,
  cardLateFee: 500_00,
  cardDueDays: 15,                 // central bank: at least 14 days between the bill and any interest
  debitAtmDaily: 50_000_00,
  debitShopDaily: 100_000_00,
  savingsRate: 3,                  // savings account, percent a year, counted every day and paid twice a year
  earlyRate: 3,                    // a plan closed early earns this instead
  dpsRate: 8,
  dpsMin: 500_00,
  dpsMax: 50_000_00,
  dpsMissedMax: 3,                 // missed months in a row before a DPS is closed
  fdrRates: { 3: 7.5, 6: 8, 12: 8.5, 24: 8.75, 36: 9 } as Record<number, number>,
  fdrMin: 10_000_00,
  fdrMax: 10_000_000_00,
  taxWithProof: 10,                // percent of interest, with proof of a tax return
  taxWithoutProof: 15,
  // Excise duty for the year: [highest balance up to, duty]. Rates change with each national budget, so check them every June.
  exciseDuty: [[400_000_00, 0], [500_000_00, 150_00], [1_000_000_00, 500_00], [5_000_000_00, 3_000_00], [10_000_000_00, 5_000_00], [20_000_000_00, 10_000_00], [50_000_000_00, 20_000_00], [Infinity, 50_000_00]],
  npsbLimit: 300_000_00,           // one instant transfer to another bank
  outsideDailyLimit: 1_000_000_00, // everything that leaves the bank from one customer in one day
  rtgsMin: 100_000_00,
  npsbFee: 10_00,
  rtgsFee: 86_00,
  walletLimit: 50_000_00,
  billLimit: 100_000_00,
  rechargeMin: 20_00,
  rechargeMax: 5_000_00,
  positivePayFrom: 50_000_00,      // a cheque of this much must first be told to the bank
  pinTries: 3,
  loginTries: 5,
  lockMinutes: 15,
};
