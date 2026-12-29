import { AppError } from '../errors';

/**
 * Bangla QR uses the EMVCo format: a line of small parts, each "2-digit tag, 2-digit length, value".
 * The last part is a checksum, so a damaged or changed code is refused.
 */
export function checksum(text: string): string {
  let crc = 0xffff;
  for (const letter of text) {
    crc ^= letter.charCodeAt(0) << 8;
    for (let i = 0; i < 8; i++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
}
const part = (tag: string, value: string) => tag + String(value.length).padStart(2, '0') + value;

export function makeQr(shop: { id: string; name: string; city: string }, takaAmount?: string): string {
  const body = part('00', '01') + part('01', takaAmount ? '12' : '11') + part('26', part('00', 'bd.demo.qr') + part('01', shop.id)) + part('52', '5411') + part('53', '050')
    + (takaAmount ? part('54', takaAmount) : '') + part('58', 'BD') + part('59', shop.name) + part('60', shop.city) + '6304';
  return body + checksum(body);
}

function split(text: string): Map<string, string> {
  const parts = new Map<string, string>();
  for (let i = 0; i < text.length;) {
    const tag = text.slice(i, i + 2), length = Number(text.slice(i + 2, i + 4)), value = text.slice(i + 4, i + 4 + length);
    if (!/^\d{2}$/.test(tag) || !/^\d{2}$/.test(text.slice(i + 2, i + 4)) || value.length !== length || parts.has(tag)) throw new AppError(400, 'This QR code cannot be read.');
    parts.set(tag, value);
    i += 4 + length;
  }
  return parts;
}
/** Reads the shop and, if the code has one, the amount in taka. */
export function readQr(code: string): { id: string; name: string; city: string; amount: string | null } {
  if (code.slice(-8, -4) !== '6304' || checksum(code.slice(0, -4)) !== code.slice(-4)) throw new AppError(400, 'This QR code is damaged or was changed. Do not pay.');
  const parts = split(code);
  const shop = split(parts.get('26') ?? '');
  const [id, name] = [shop.get('01'), parts.get('59')];
  if (shop.get('00') !== 'bd.demo.qr' || !id || !name || parts.get('53') !== '050') throw new AppError(400, 'This QR code cannot be read.');
  return { id, name, city: parts.get('60') ?? '', amount: parts.get('54') ?? null };
}
