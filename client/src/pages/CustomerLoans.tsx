import { useState } from 'react';
import { api, useLoad } from '../api';
import { PinInput } from '../PinInput';
import { useText } from '../text';
import { Badge, Button, Card, Dialog, Form, Input, Loaded, Page, Select, Status, Table, useAction } from '../ui';
import type { Account } from './CustomerHome';

type Loan = { id: number; principal: number; months: number; annual_rate: number; total_payable: number; outstanding: number; purpose: string; status: string; created_at: string; instalments: { n: number; due_day: string; amount: number; paid: number; was_late: boolean }[] };
const RATE = 9; // the server decides the real rate; this is only for the calculator

const next = (l: Loan) => l.instalments.find((i) => i.paid < i.amount)!;

export function CustomerLoans() {
  const { t, money, digits, date } = useText();
  const loans = useLoad<Loan[]>('/my/loans');
  const accounts = useLoad<Account[]>('/my/accounts');
  const active = accounts.data?.filter((a) => a.status === 'active') ?? [];
  const [taka, setTaka] = useState(50000);
  const [months, setMonths] = useState(12);
  const [form, setForm] = useState({ accountId: '', purpose: '', pin: '' });
  const [paying, setPaying] = useState<{ loan: Loan; key: string } | null>(null);
  const [pay, setPay] = useState({ amount: '', pin: '' });
  const apply = useAction(), repay = useAction();
  const total = taka * 100 + Math.round((taka * 100 * RATE * months) / 1200);

  return (
    <Page title={t('Loans')} intro={t('A loan officer checks your application, and a different manager approves it.')}>
      <Loaded from={loans}>{(rows) => rows.length ? (
        <div className="grid gap-5 lg:grid-cols-2">{rows.map((l) => (
          <Card key={l.id}>
            <div className="flex items-start justify-between"><h2>{l.purpose}</h2><Status value={l.status} /></div>
            <p className="mt-2 text-2xl font-semibold tabular-nums">{money(l.principal)}</p>
            <p className="text-sm text-muted">{t('{months} months, {rate}% a year', { months: digits(l.months), rate: digits(l.annual_rate) })} · {date(l.created_at)}</p>
            {(l.status === 'active' || l.status === 'repaid') && <>
              <div className="mt-4 h-2.5 overflow-hidden rounded-full bg-tint"><div className="h-full rounded-full bg-main" style={{ width: `${(1 - l.outstanding / l.total_payable) * 100}%` }} /></div>
              <p className="mt-1 text-sm text-muted">{t('{amount} left to pay', { amount: money(l.outstanding) })}</p>
            </>}
            {l.instalments.length > 0 && (
              <details className="mt-3">
                <summary className="cursor-pointer font-semibold text-main-text">{l.status === 'active' ? t('Next: {amount} on {day}. See all months', { amount: money(next(l).amount - next(l).paid), day: date(next(l).due_day) }) : t('See all months')}</summary>
                <div className="mt-3"><Table rows={l.instalments.map((i) => ({ ...i, id: i.n }))} columns={[
                  { head: t('Date'), cell: (i) => date(i.due_day) }, { head: t('Amount'), right: true, cell: (i) => money(i.amount) },
                  { head: t('Status'), right: true, cell: (i) => (i.paid === i.amount ? <Badge tone={i.was_late ? 'warn' : 'good'}>{i.was_late ? t('Paid late') : t('Paid')}</Badge> : i.was_late ? <Badge tone="bad">{t('Late')}</Badge> : i.paid ? <Badge>{t('Partly paid')}</Badge> : '') },
                ]} /></div>
              </details>
            )}
            {l.status === 'active' && <p className="mt-3 text-sm text-muted">{t('The bank takes each payment from your account on its day. You can also pay early.')}</p>}
            {l.status === 'active' && <Button className="mt-3" onClick={() => { setPay({ amount: '', pin: '' }); setPaying({ loan: l, key: crypto.randomUUID() }); }}>{t('Make a payment')}</Button>}
          </Card>
        ))}</div>
      ) : null}</Loaded>
      <Card>
        <h2 className="mb-4">{t('Loan calculator and application')}</h2>
        <div className="grid gap-8 lg:grid-cols-2">
          <div className="space-y-5">
            {([['Loan amount', taka, setTaka, 5000, 1000000, 5000, money(taka * 100)], ['How long', months, setMonths, 3, 60, 1, t('{n} months', { n: digits(months) })]] as const).map(([label, value, change, min, max, step, shown]) => (
              <label key={label} className="block">
                <span className="flex justify-between text-sm font-semibold"><span>{t(label)}</span><span>{shown}</span></span>
                <input type="range" min={min} max={max} step={step} value={value} onChange={(e) => change(Number(e.target.value))} className="mt-2 w-full accent-main" />
              </label>
            ))}
            <dl className="grid grid-cols-2 gap-3 rounded-xl bg-tint p-4">
              <div><dt className="text-sm text-muted">{t('Each month')}</dt><dd className="text-xl font-semibold tabular-nums">{money(Math.round(total / months))}</dd></div>
              <div><dt className="text-sm text-muted">{t('Total to pay back')}</dt><dd className="text-xl font-semibold tabular-nums">{money(total)}</dd></div>
            </dl>
          </div>
          <Form onSubmit={() => apply.run(async () => {
            await api.post('/my/loans', { accountId: Number(form.accountId || active[0]?.id), amount: String(taka), months, purpose: form.purpose, pin: form.pin });
            setForm({ ...form, purpose: '', pin: '' }); loans.reload();
          }, t('Application sent.'))}>
            <Select label={t('Pay the loan into')} value={form.accountId || String(active[0]?.id ?? '')} onChange={(e) => setForm({ ...form, accountId: e.target.value })} required>{active.map((a) => <option key={a.id} value={a.id}>{digits(a.account_number)}</option>)}</Select>
            <Input label={t('What is it for?')} value={form.purpose} onChange={(e) => setForm({ ...form, purpose: e.target.value })} minLength={5} maxLength={500} required />
            <PinInput value={form.pin} onChange={(pin) => setForm({ ...form, pin })} />
            {apply.notice}
            <Button type="submit" busy={apply.busy}>{t('Apply for this loan')}</Button>
          </Form>
        </div>
      </Card>
      {paying && (
        <Dialog title={t('Make a payment')} onClose={() => setPaying(null)}>
          <Form onSubmit={() => repay.run(async () => { await api.post(`/my/loans/${paying.loan.id}/repayments`, pay, paying.key); setPaying(null); loans.reload(); accounts.reload(); }, t('Payment received.'))}>
            <p className="text-muted">{t('{amount} left to pay', { amount: money(paying.loan.outstanding) })}</p>
            <Input label={t('Amount in taka')} value={pay.amount} onChange={(e) => setPay({ ...pay, amount: e.target.value })} inputMode="decimal" pattern="[0-9]{1,9}([.][0-9]{1,2})?" required autoFocus />
            <PinInput value={pay.pin} onChange={(pin) => setPay({ ...pay, pin })} />
            {repay.notice}
            <Button type="submit" busy={repay.busy}>{t('Pay')}</Button>
          </Form>
        </Dialog>
      )}
    </Page>
  );
}
