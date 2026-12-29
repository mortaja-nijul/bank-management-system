import { PiggyBank, Sprout } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api, useLoad } from '../api';
import { useText } from '../text';
import { Button, Card, Form, Input, Loaded, Notice, Page, Select, Status, useAction } from '../ui';
import { PinDialog } from './Cards';
import type { Account } from './CustomerHome';

type Plan = { id: number; reference: string; kind: 'dps' | 'fdr'; amount: number; months: number; annual_rate: number; held: number; months_paid: number; next_day: string; auto_renew: boolean; status: string; interest_paid: number; tax_cut: number; atEnd: number | null };
type Data = { plans: Plan[]; earned: number; taxProof: boolean; rates: { savings: number; dps: number; fdr: Record<string, number>; early: number; tax: number } };
type Quote = { rate: number; paidIn: number; interest: number; tax: number; atEnd: number };

export function Savings() {
  const { t, money, digits } = useText();
  const load = useLoad<Data>('/my/savings');
  return (
    <Page title={t('Savings')} intro={t('Save a little each month, or keep one amount for a fixed time.')}>
      <Loaded from={load}>{(d) => (
        <>
          {d.plans.filter((p) => p.status === 'active').map((p) => <PlanCard key={p.id} plan={p} early={d.rates.early} reload={load.reload} />)}
          <NewPlan data={d} onDone={load.reload} />
          <div className="grid items-start gap-5 lg:grid-cols-2">
            <Card><h2>{t('Interest in your savings account')}</h2><p className="mt-2 text-3xl font-semibold tabular-nums">{money(d.earned)}</p><p className="text-sm text-muted">{t('{rate}% a year, counted every day. It is added on 30 June and 31 December.', { rate: digits(d.rates.savings) })}</p></Card>
            <TaxProof data={d} reload={load.reload} />
          </div>
          {d.plans.some((p) => p.status !== 'active') && (
            <Card><h2 className="mb-3">{t('Ended plans')}</h2><ul className="divide-y divide-line">{d.plans.filter((p) => p.status !== 'active').map((p) => (
              <li key={p.id} className="flex flex-wrap items-center justify-between gap-3 py-3"><span><span className="font-semibold">{p.kind.toUpperCase()} · {money(p.amount)}</span><span className="block text-sm text-muted">{t('Interest')} {money(p.interest_paid)} · {t('Tax')} {money(p.tax_cut)}</span></span><Status value={p.status} /></li>
            ))}</ul></Card>
          )}
        </>
      )}</Loaded>
    </Page>
  );
}

function PlanCard({ plan: p, early, reload }: { plan: Plan; early: number; reload: () => void }) {
  const { t, money, digits, date } = useText();
  const [closing, setClosing] = useState(false);
  const done = p.kind === 'dps' ? p.months_paid / p.months : null;
  return (
    <Card>
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
        <div><h2 className="text-lg">{p.kind === 'dps' ? t('Monthly savings (DPS)') : t('Fixed deposit (FDR)')}</h2><p className="text-sm text-muted">{digits(p.reference)} · {t('{rate}% a year', { rate: digits(Number(p.annual_rate)) })}{p.auto_renew && ` · ${t('Renews by itself')}`}</p></div>
        <Button kind="soft" onClick={() => setClosing(true)}>{t('Close early')}</Button>
      </div>
      {done !== null && <div className="mt-4"><div role="img" aria-label={t('{n} of {all} months paid', { n: digits(p.months_paid), all: digits(p.months) })} className="h-3 overflow-hidden rounded-full bg-tint"><div className="h-full rounded-full bg-main" style={{ width: `${done * 100}%` }} /></div><p className="mt-1 text-sm text-muted">{t('{n} of {all} months paid', { n: digits(p.months_paid), all: digits(p.months) })}</p></div>}
      <dl className="mt-4 grid grid-cols-2 gap-4 lg:grid-cols-4">{[
        [t('Saved so far'), money(p.held)], [p.kind === 'dps' ? t('Each month') : t('Time'), p.kind === 'dps' ? money(p.amount) : t('{n} months', { n: digits(p.months) })], [p.kind === 'dps' && p.months_paid < p.months ? t('Next payment') : t('Ends on'), date(p.next_day)], [t('You get at the end'), money(p.atEnd ?? 0)],
      ].map(([k, v]) => <div key={k}><dt className="text-sm text-muted">{k}</dt><dd className="font-semibold tabular-nums">{v}</dd></div>)}</dl>
      {closing && <PinDialog title={t('Close this plan early?')} confirm={t('Yes, close it')} done={t('Plan closed. The money is in your account.')} onClose={() => setClosing(false)} onConfirm={(pin) => api.post(`/my/savings/${p.id}/close`, { pin }).then(reload)}><Notice tone="warn">{t('You lose most of the interest. An early close earns only {rate}% a year, for full months.', { rate: digits(early) })}</Notice></PinDialog>}
    </Card>
  );
}

function NewPlan({ data, onDone }: { data: Data; onDone: () => void }) {
  const { t, money, digits } = useText();
  const accounts = useLoad<Account[]>('/my/accounts');
  const active = accounts.data?.filter((a) => a.status === 'active') ?? [];
  const [kind, setKind] = useState<'dps' | 'fdr'>('dps');
  const [form, setForm] = useState({ amount: '2000', months: 36, accountId: '', autoRenew: false });
  const [quote, setQuote] = useState<Quote | null>(null);
  const [key, setKey] = useState('');
  const [asking, setAsking] = useState(false);
  const choose = (next: 'dps' | 'fdr') => { setKind(next); setForm({ ...form, amount: next === 'dps' ? '2000' : '50000', months: next === 'dps' ? 36 : 12 }); };
  useEffect(() => {
    let current = true;
    setQuote(null);
    if (!/^\d{1,9}(\.\d{1,2})?$/.test(form.amount) || !Number(form.amount)) return;
    const wait = setTimeout(() => api.post('/my/savings/quote', { kind, amount: form.amount, months: form.months }).then((q) => current && setQuote(q), () => {}), 250);
    return () => { current = false; clearTimeout(wait); };
  }, [kind, form.amount, form.months, data.taxProof]);
  const times = kind === 'dps' ? [12, 24, 36, 60, 120] : Object.keys(data.rates.fdr).map(Number);
  return (
    <Card>
      <h2 className="mb-3">{t('Start a new plan')}</h2>
      <div className="mb-5 grid gap-3 sm:grid-cols-2">{([['dps', t('Monthly savings (DPS)'), t('A fixed amount each month'), Sprout], ['fdr', t('Fixed deposit (FDR)'), t('One amount, kept for a fixed time'), PiggyBank]] as const).map(([id, name, text, Icon]) => (
        <button key={id} type="button" aria-pressed={kind === id} onClick={() => choose(id)} className={`flex items-center gap-4 rounded-2xl border p-4 text-left transition active:scale-95 ${kind === id ? 'border-main-text bg-tint' : 'border-line hover:bg-tint'}`}><Icon size={28} className="shrink-0 text-main-text" aria-hidden /><span><span className="block font-semibold">{name}</span><span className="block text-sm text-muted">{text}</span></span></button>
      ))}</div>
      <div className="grid gap-8 lg:grid-cols-2">
        <Form onSubmit={() => { setKey(crypto.randomUUID()); setAsking(true); }}>
          <Input label={kind === 'dps' ? t('Amount each month in taka') : t('Amount in taka')} value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} inputMode="decimal" pattern="[0-9]{1,9}([.][0-9]{1,2})?" required />
          <Select label={t('Time')} value={String(form.months)} onChange={(e) => setForm({ ...form, months: Number(e.target.value) })}>{times.map((m) => <option key={m} value={m}>{t('{n} months', { n: digits(m) })}{kind === 'fdr' && ` · ${digits(data.rates.fdr[m])}%`}</option>)}</Select>
          <Select label={t('Pay from')} value={form.accountId || String(active[0]?.id ?? '')} onChange={(e) => setForm({ ...form, accountId: e.target.value })}>{active.map((a) => <option key={a.id} value={a.id}>{digits(a.account_number)} · {money(a.balance)}</option>)}</Select>
          {kind === 'fdr' && <label className="flex items-center gap-3"><input type="checkbox" className="size-5 accent-main" checked={form.autoRenew} onChange={(e) => setForm({ ...form, autoRenew: e.target.checked })} />{t('Start again by itself at the end')}</label>}
          <Button type="submit">{t('Start this plan')}</Button>
        </Form>
        {quote && (
          <div className="pop self-start rounded-2xl bg-tint p-5"><p className="text-sm text-muted">{t('You get at the end')}</p><p className="text-3xl font-semibold tabular-nums">{money(quote.atEnd)}</p>
            <dl className="mt-4 space-y-2">{[[t('You put in'), money(quote.paidIn)], [t('Interest at {rate}%', { rate: digits(quote.rate) }), `+${money(quote.interest)}`], [t('Tax on interest, {rate}%', { rate: digits(data.rates.tax) }), `−${money(quote.tax)}`]].map(([k, v]) => <div key={k} className="flex justify-between gap-4"><dt className="text-muted">{k}</dt><dd className="font-semibold tabular-nums">{v}</dd></div>)}</dl></div>
        )}
      </div>
      {asking && <PinDialog title={t('Start this plan?')} confirm={t('Start this plan')} done={t('Your plan has started.')} onClose={() => setAsking(false)} onConfirm={(pin) => api.post('/my/savings', { kind, amount: form.amount, months: form.months, accountId: Number(form.accountId || active[0]?.id), autoRenew: form.autoRenew, pin }, key).then(() => { accounts.reload(); onDone(); })}>
        <p>{kind === 'dps' ? t('The bank takes {amount} from your account now and on this day each month.', { amount: money(Math.round(Number(form.amount) * 100)) }) : t('The bank takes {amount} from your account now.', { amount: money(Math.round(Number(form.amount) * 100)) })}</p></PinDialog>}
    </Card>
  );
}

function TaxProof({ data, reload }: { data: Data; reload: () => void }) {
  const { t, digits } = useText();
  const [number, setNumber] = useState('');
  const action = useAction();
  return (
    <Card>
      <h2>{t('Tax on your interest')}: {digits(data.rates.tax)}%</h2>
      {data.taxProof ? <p className="mt-2">{t('Your tax return is on file, so the lower tax is used.')}</p> : (
        <Form className="mt-2" onSubmit={() => action.run(async () => { await api.post('/my/tax-return', { number }); reload(); }, t('Saved.'))}>
          <p className="text-sm text-muted">{t('Give proof of your tax return and the tax falls to 10%.')}</p>
          <Input label={t('Tax return receipt number')} value={number} onChange={(e) => setNumber(e.target.value)} pattern="[0-9A-Za-z\-]{6,30}" required />
          {action.notice}<Button type="submit" kind="soft" busy={action.busy}>{t('Save')}</Button>
        </Form>
      )}
    </Card>
  );
}
