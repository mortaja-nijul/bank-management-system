import { rules } from '../config';

/** Made-up cards. The incomes and rates are this demo bank's own, inside the central bank's limits. */
export const cardProducts = {
  teesta: { name: 'Teesta Classic', minIncome: 20_000_00, maxLimit: 100_000_00, annualRate: 24 },
  barendra: { name: 'Barendra Gold', minIncome: 50_000_00, maxLimit: 500_000_00, annualRate: 22 },
  kanchan: { name: 'Kanchan Platinum', minIncome: 100_000_00, maxLimit: 2_000_000_00, annualRate: 20 },
} as const;
export type Product = keyof typeof cardProducts;

export type Applicant = {
  product: Product; age: number; hasEtin: boolean; monthlyIncome: number; monthlyDebt: number;
  hasCheckedAccount: boolean;      // the manager checked their papers when the account was opened
  cleanHistory: boolean;           // no overdue bill or loan in this bank (stands in for a CIB report)
  otherCardLimits: number;         // limits of cards they already have here
};
export type Check = { rule: 'age' | 'etin' | 'kyc' | 'history' | 'income' | 'debt'; ok: boolean };

/** Decides if someone can have a card, and how high the limit can be. No database, so it is easy to test. */
export function checkEligibility(a: Applicant): { eligible: boolean; checks: Check[]; maxLimit: number } {
  const product = cardProducts[a.product];
  // The bank assumes the customer pays the minimum on a full card, and asks if that still fits in the budget.
  const freeForDebt = Math.floor((a.monthlyIncome * rules.cardDebtShare) / 100) - a.monthlyDebt;
  const byDebt = Math.floor((Math.max(0, freeForDebt) * 100) / rules.cardMinimumPercent);
  const highest = Math.max(0, Math.min(byDebt, a.monthlyIncome * rules.cardIncomeMultiple, product.maxLimit, rules.cardUnsecuredCap - a.otherCardLimits));
  const maxLimit = Math.floor(highest / 1_000_00) * 1_000_00; // round down to a full thousand
  const checks: Check[] = [
    { rule: 'age', ok: a.age >= 18 },
    { rule: 'etin', ok: a.hasEtin },
    { rule: 'kyc', ok: a.hasCheckedAccount },
    { rule: 'history', ok: a.cleanHistory },
    { rule: 'income', ok: a.monthlyIncome >= product.minIncome },
    { rule: 'debt', ok: maxLimit >= 10_000_00 },
  ];
  const eligible = checks.every((c) => c.ok);
  return { eligible, checks, maxLimit: eligible ? maxLimit : 0 };
}
