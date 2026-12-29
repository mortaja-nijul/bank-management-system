import { PGlite } from '@electric-sql/pglite';
import { createApp } from '../../server/app';
import { inTransaction } from '../../server/db';
import { fillDemoData } from '../../server/demo-data';
import { handleErrors } from '../../server/middleware';
import first from '../../server/migrations/001_init.sql?raw';
import second from '../../server/migrations/002_cards.sql?raw';
import third from '../../server/migrations/003_savings_payments.sql?raw';
import fourth from '../../server/migrations/004_branches_kyc_cheques.sql?raw';
import { engine } from './pg';

export type Answer = { status: number; body: any };
export const isPreview = true;

async function file(name: string) {
  const res = await fetch(new URL(name, document.baseURI));
  if (!res.ok) throw new Error(`${name}: ${res.status}`);
  return res;
}
/** Starts PostgreSQL in the browser and fills it with the demo data. */
async function start() {
  const [main, init, data] = await Promise.all([file('db/pglite.wasm'), file('db/initdb.wasm'), file('db/start.json')]);
  const [pgliteWasmModule, initdbWasmModule, fsBundle] = await Promise.all([main.arrayBuffer().then(WebAssembly.compile), init.arrayBuffer().then(WebAssembly.compile), data.json().then(({ data }) => new Blob([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))]))]);
  engine.db = await PGlite.create({ pgliteWasmModule, initdbWasmModule, fsBundle } as any);
  for (const migration of [first, second, third, fourth]) await inTransaction((db) => db.query(migration));
  await fillDemoData(process.env.DEMO_PASSWORD!, process.env.DEMO_PIN!);
  return createApp() as any;
}
const started = start();

export async function transport(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Answer> {
  const app = await started;
  const url = new URL(`/api${path}`, 'http://preview');
  const answer: Answer = { status: 200, body: {} };
  const lower = Object.fromEntries(Object.entries({ ...headers, 'User-Agent': 'This browser' }).map(([k, v]) => [k.toLowerCase(), v]));
  const req = { method, path: url.pathname, baseUrl: '', query: Object.fromEntries(url.searchParams), body: JSON.parse(JSON.stringify(body ?? {})), params: {}, ip: '127.0.0.1', get: (name: string) => lower[name.toLowerCase()] };
  const res: any = { done: false, status(code: number) { answer.status = code; return res; }, json(value: unknown) { answer.body = JSON.parse(JSON.stringify(value)); res.done = true; }, clearCookie: () => res, type: () => res, attachment: () => res };
  try { await app.run(req, res); } catch (error) { handleErrors(error, req as any, res, () => {}); }
  return answer;
}
export function openStatement() {
  window.dispatchEvent(new CustomEvent('preview-note'));
}
