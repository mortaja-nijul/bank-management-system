import { z } from 'zod';

/** Turns "1250.50" taka into 125050 paisa without using decimals. */
export const takaText = z.string().regex(/^\d{1,9}(\.\d{1,2})?$/, 'Enter an amount such as 1250 or 1250.50.').transform((text) => {
  const [taka, paisa = ''] = text.split('.');
  return Number(taka) * 100 + Number(paisa.padEnd(2, '0'));
});
export const amount = takaText.refine((paisa) => paisa > 0, 'The amount must be more than zero.');
export const id = z.coerce.number().int().positive().max(2_147_483_647);
export const note = z.string().trim().max(140).default('');
export const reason = z.string().trim().min(5, 'Write a short reason.').max(500);
export const accountNumber = z.string().regex(/^\d{10}$/, 'An account number has 10 digits.');
export const pin = z.string().regex(/^\d{5}$/, 'The PIN has 5 digits.');
export const email = z.string().trim().toLowerCase().max(200).pipe(z.email('Enter a valid email address.'));
export const fullName = z.string().trim().min(2, 'Enter the full name.').max(100);
export const page = z.coerce.number().int().min(1).max(10_000).default(1);
// bcrypt only reads the first 72 bytes, so longer passwords are refused.
export const newPassword = z.string().min(8, 'Use at least 8 characters.')
  .refine((p) => new TextEncoder().encode(p).length <= 72, 'The password is too long.')
  .refine((p) => /[a-z]/i.test(p) && /\d/.test(p), 'Use both letters and numbers.');
