import path from 'node:path';
import PDFDocument from 'pdfkit';
import { pool } from '../db';
import { notFound } from '../errors';
import { taka } from './records';

const banglaFont = path.resolve('server/assets/NotoSansBengali.ttf');
const isBangla = (text: string) => /[\u0980-\u09FF]/.test(text);
const day = (d: Date) => d.toLocaleDateString('en-GB', { timeZone: 'Asia/Dhaka', day: '2-digit', month: 'short', year: 'numeric' });

export async function entries(accountId: number, limit: number, offset: number) {
  return (await pool.query(
    `SELECT e.id, e.amount, e.balance_after, e.created_at, t.id AS transaction_id, t.kind, t.note,
            CASE WHEN o.type = 'internal' THEN 'Bank' ELSE '******' || right(o.account_number, 4) END AS other_account
     FROM ledger_entries e JOIN transactions t ON t.id = e.transaction_id
     JOIN accounts o ON o.id = CASE WHEN t.from_account_id = e.account_id THEN t.to_account_id ELSE t.from_account_id END
     WHERE e.account_id = $1 ORDER BY e.id DESC LIMIT $2 OFFSET $3`, [accountId, limit, offset])).rows;
}

/** A PDF of the latest 200 entries. */
export async function statementPdf(accountId: number): Promise<{ name: string; pdf: PDFKit.PDFDocument }> {
  const account = (await pool.query('SELECT a.*, u.full_name FROM accounts a JOIN users u ON u.id = a.user_id WHERE a.id = $1', [accountId])).rows[0];
  if (!account) throw notFound('Account');
  const rows = await entries(accountId, 200, 0);

  const pdf = new PDFDocument({ size: 'A4', margin: 48, info: { Title: `Statement ${account.account_number}` } });
  const write = (text: string, x: number, y: number, options: PDFKit.Mixins.TextOptions = {}) =>
    pdf.font(isBangla(text) ? banglaFont : 'Helvetica').text(text, x, y, { lineBreak: false, ...options });

  pdf.fontSize(18); write('Account statement', 48, 48);
  pdf.fontSize(10);
  write(account.full_name, 48, 78);
  write(`Account ${account.account_number} (${account.type})`, 48, 94);
  write(`Balance ${taka(account.balance)} on ${day(new Date())}`, 48, 110);
  write('Demo bank. Not a real bank document.', 48, 126);

  const header = (y: number) => {
    pdf.fontSize(9);
    write('Date', 48, y); write('Details', 125, y);
    write('Amount', 340, y, { width: 95, align: 'right' }); write('Balance', 445, y, { width: 102, align: 'right' });
    pdf.moveTo(48, y + 14).lineTo(547, y + 14).stroke();
    return y + 22;
  };
  let y = header(156);
  for (const row of rows) {
    if (y > 770) { pdf.addPage(); y = header(48); }
    write(day(row.created_at), 48, y);
    write(`${row.kind.replace('_', ' ')} · ${row.other_account}`, 125, y);
    write(`${row.amount < 0 ? '-' : '+'}${taka(Math.abs(row.amount)).slice(4)}`, 340, y, { width: 95, align: 'right' });
    write(taka(row.balance_after).slice(4), 445, y, { width: 102, align: 'right' });
    if (row.note) { y += 12; write(row.note.length > 45 ? `${row.note.slice(0, 45)}…` : row.note, 125, y); }
    y += 18;
  }
  pdf.end();
  return { name: `statement-${account.account_number}.pdf`, pdf };
}
