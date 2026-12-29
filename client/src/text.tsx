import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { bangla, banglaMessages, banglaStatus } from './bangla';

export type Language = 'en' | 'bn';
type Theme = 'light' | 'dark';

// Browsers can block storage, so a failure here must never break the page.
const read = (key: string) => { try { return localStorage.getItem(key); } catch { return null; } };
const save = (key: string, value: string) => { try { localStorage.setItem(key, value); } catch { /* not important */ } };

const english: Record<string, string> = {
  under_review: 'Safety check', in_progress: 'In progress', loan_officer: 'Loan officer', risk_officer: 'Risk officer',
  debit_atm: 'Cash machine', debit_shop: 'Debit card', plan_deposit: 'Savings plan', plan_payout: 'Plan ended', tax: 'Tax', excise_duty: 'Excise duty', payment_return: 'Payment returned', recharge: 'Mobile recharge', wallet: 'Mobile wallet', bank: 'Other bank', qr: 'Bangla QR', processing: 'On the way', requested: 'Waiting for the bank', payments: 'Bills and payments',
  card_officer: 'Card officer', inactive: 'Not active yet', part_paid: 'Partly paid', cash: 'Cash advance', late_fee: 'Late fee', card_purchase: 'Card purchase', card_cash: 'Card cash advance', card_payment: 'Card payment', card_charge: 'Card charge', card_refund: 'Card refund', points: 'Points used',
  loan_disbursement: 'Loan paid out', loan_repayment: 'Loan payment', unauthorised_transaction: 'I did not make this transaction', transfer_problem: 'Transfer problem',
  cash_deposit: 'Cash deposit', recommended: 'Waiting for manager', submitted: 'Waiting for check', loan_applications: 'Loan applications', new_accounts: 'New accounts', unused: 'Not used',
};
const plain = (value: string) => english[value] ?? value.charAt(0).toUpperCase() + value.slice(1).replaceAll('_', ' ');

function build(language: Language) {
  const bn = language === 'bn';
  const locale = bn ? 'bn-BD' : 'en-IN';
  const t = (text: string, values: Record<string, string | number> = {}) =>
    Object.entries(values).reduce((out, [name, value]) => out.replace(`{${name}}`, String(value)), (bn && bangla[text]) || text);
  const digits = (value: string | number) => (bn ? String(value).replace(/\d/g, (d) => '০১২৩৪৫৬৭৮৯'[Number(d)]) : String(value));
  const date = (value: string) => new Date(value).toLocaleDateString(bn ? 'bn-BD' : 'en-GB', { timeZone: 'Asia/Dhaka', day: 'numeric', month: 'short', year: 'numeric' });
  return {
    language, t, digits, date,
    status: (value: string) => (bn && banglaStatus[value]) || plain(value),
    /** Text that comes from the server: errors and alerts. */
    message: (text: string) => {
      const found = bn && banglaMessages.patterns.find(([pattern]) => pattern.test(text));
      const words = (bn && banglaMessages.exact[text]) || (found ? text.replace(...found) : text);
      const tidy = words.replace(/\b\d{4}-\d{2}-\d{2}\b/g, (day) => date(day)).replace(/BDT /g, '৳\u00a0');
      return found ? digits(tidy) : tidy;
    },
    money: (paisa: number) => `${paisa < 0 ? '−' : ''}৳\u00a0${(Math.abs(paisa) / 100).toLocaleString(locale, { minimumFractionDigits: 2 })}`,
    count: (n: number) => n.toLocaleString(locale),
    time: (value: string) => new Date(value).toLocaleString(bn ? 'bn-BD' : 'en-GB', { timeZone: 'Asia/Dhaka', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true }),
    month: (value: string) => new Date(`${value}-15`).toLocaleDateString(bn ? 'bn-BD' : 'en-GB', { month: 'short' }),
  };
}

type Settings = ReturnType<typeof build> & { setLanguage: (l: Language) => void; theme: Theme; setTheme: (t: Theme) => void };
const Context = createContext<Settings>(null!);
export const useText = () => useContext(Context);

export function TextProvider({ children }: { children: ReactNode }) {
  const [language, setLanguage] = useState<Language>(() => (read('language') === 'bn' ? 'bn' : 'en'));
  const [theme, setTheme] = useState<Theme>(() => (read('theme') as Theme) || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'));
  useEffect(() => { document.documentElement.lang = language; save('language', language); }, [language]);
  useEffect(() => { document.documentElement.dataset.theme = theme; save('theme', theme); }, [theme]);
  return <Context value={{ ...build(language), setLanguage, theme, setTheme }}>{children}</Context>;
}
