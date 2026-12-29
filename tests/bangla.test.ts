import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, it } from 'vitest';
import { bangla } from '../client/src/bangla';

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
