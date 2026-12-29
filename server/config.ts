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
  pinTries: 3,
  loginTries: 5,
  lockMinutes: 15,
};
