import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, it } from 'vitest';
import { bangla, banglaMessages, banglaStatus } from '../client/src/bangla';

it('every text on every screen has a Bangla version', () => {
  const folder = path.resolve('client/src');
  const code = readdirSync(folder, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.tsx')).map((f) => readFileSync(path.join(folder, f), 'utf8')).join('\n');
  const used = [...code.matchAll(/\bt\('([^']+)'/g), ...code.matchAll(/label: '([^']+)'/g)].map((m) => m[1]);
  expect(used.length).toBeGreaterThan(250);
  expect([...new Set(used)].filter((text) => !bangla[text])).toEqual([]);
});
it('keeps every {value} in the Bangla text', () => {
  const values = (text: string) => (text.match(/\{\w+\}/g) ?? []).sort();
  for (const [en, bn] of Object.entries(bangla)) expect(values(bn), en).toEqual(values(en));
});

it('every alert the bank writes on its own has a Bangla version', () => {
  const folder = path.resolve('server/services');
  const code = readdirSync(folder).map((f) => readFileSync(path.join(folder, f), 'utf8')).join('\n');
  // Turn each `text ${value}` into an example sentence and see whether a Bangla pattern knows it.
  const example = (text: string) => text.replace(/\$\{nameOf\([^}]*\)\}/g, 'DPS PLN-000001').replace(/\$\{taka\((?:[^()]|\([^()]*\))*\)\}/g, 'BDT 1,000.00').replace(/\$\{reference\([^}]*\)\}/g, 'PAY-000001')
    .replace(/\$\{hidden\([^}]*\)\}/g, '...7890').replace(/\$\{[^}]*\}/g, '1234').replace('Cash 1234', 'Cash deposit');
  const alerts = [...code.matchAll(/notify\(db, [\w.]+, (?:\w+\s*\?\s*)?([`'])(.+?)\1/g)].map((m) => example(m[2])).filter((text) => !text.includes('${'));
  expect(alerts.length).toBeGreaterThan(20);
  expect(alerts.filter((a) => !banglaMessages.exact[a] && !banglaMessages.patterns.some(([p]) => p.test(a)))).toEqual([]);
});
it('every service that can be paused has a Bangla name', () => {
  for (const name of ['transfers', 'loan_applications', 'new_accounts', 'cards', 'debit_cards', 'savings_plans', 'payments']) expect(banglaStatus[name], name).toBeTruthy();
});
