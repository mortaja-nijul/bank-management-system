import { config } from '../config';
import type { Db } from '../db';

/**
 * Codes from an authenticator app (TOTP, RFC 6238): a secret key and the current half minute give a 6-digit code.
 * Nothing is sent by SMS, so a stolen SIM card does not help a thief.
 */
const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export function toBase32(bytes: Uint8Array): string {
  let bits = '';
  for (const b of bytes) bits += b.toString(2).padStart(8, '0');
  return bits.match(/.{1,5}/g)!.map((five) => letters[parseInt(five.padEnd(5, '0'), 2)]).join('');
}
function fromBase32(text: string): Uint8Array<ArrayBuffer> {
  const bits = [...text].map((l) => letters.indexOf(l).toString(2).padStart(5, '0')).join('');
  return Uint8Array.from(bits.match(/.{8}/g)!, (b) => parseInt(b, 2));
}
export const newSecret = () => toBase32(crypto.getRandomValues(new Uint8Array(20)));
export const stepNow = (now = Date.now()) => Math.floor(now / 30_000);

export async function codeAt(secret: string, step: number): Promise<string> {
  const time = new DataView(new ArrayBuffer(8));
  time.setBigUint64(0, BigInt(step));
  const key = await crypto.subtle.importKey('raw', fromBase32(secret), { name: 'HMAC', hash: 'SHA-1' }, false, ['sign']);
  const mac = new DataView(await crypto.subtle.sign('HMAC', key, time.buffer));
  const start = mac.getUint8(19) & 15;
  return String((mac.getUint32(start) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

// The secret is encrypted, so a stolen copy of the database alone cannot make codes.
const lockKey = async () => crypto.subtle.importKey('raw', await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`two-step:${config.sessionSecret}`)), 'AES-GCM', false, ['encrypt', 'decrypt']);
const hex = (bytes: Uint8Array) => [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
const unhex = (text: string) => Uint8Array.from(text.match(/../g)!, (h) => parseInt(h, 16));
export async function encrypt(secret: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  return `${hex(iv)}.${hex(new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await lockKey(), new TextEncoder().encode(secret))))}`;
}
export async function decrypt(stored: string): Promise<string> {
  const [iv, data] = stored.split('.').map(unhex);
  return new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, await lockKey(), data));
}
export const hashCode = async (code: string) => hex(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(code))));

/** Accepts this half minute and the ones beside it, because phone clocks differ a little. Each code works once. */
export async function checkCode(db: Db, userId: number, code: string): Promise<boolean> {
  const user = (await db.query('SELECT totp_secret FROM users WHERE id = $1', [userId])).rows[0];
  if (!user?.totp_secret) return false;
  if (code.length > 6) return !!(await db.query('DELETE FROM recovery_codes WHERE user_id = $1 AND code_hash = $2 RETURNING user_id', [userId, await hashCode(code)])).rowCount;
  const secret = await decrypt(user.totp_secret);
  for (const step of [stepNow() - 1, stepNow(), stepNow() + 1]) {
    if (await codeAt(secret, step) !== code) continue;
    return !!(await db.query('UPDATE users SET totp_last_step = $2 WHERE id = $1 AND totp_last_step < $2 RETURNING id', [userId, step])).rowCount;
  }
  return false;
}
