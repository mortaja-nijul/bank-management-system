import { Building2, CalendarClock, FileText, QrCode, Smartphone, Wallet, type LucideIcon } from 'lucide-react';
import { useState } from 'react';
import { useMe } from '../App';
import { api, useLoad } from '../api';
import { useText } from '../text';
import { Button, Card, Form, Input, Loaded, Notice, Page, Select, Status, Table, useAction } from '../ui';
import { PinDialog } from './Cards';
import type { Account } from './CustomerHome';

type Payment = { id: number; reference: string; kind: string; network: string | null; name: string; number: string; amount: number; fee: number; status: string; risk_reasons: string[]; decision_note: string | null; ready_day: string | null; created_at: string };
type Schedule = { id: number; reference: string; kind: string; to: string; amount: number; repeat: string; next_day: string; status: string; last_result: string };
type Data = { payments: Payment[]; schedules: Schedule[]; billers: string[]; banks: string[]; qrs: { label: string; code: string }[]; today: string; fees: { npsb: number; rtgs: number }; rtgsMin: number };
type Tab = 'bill' | 'recharge' | 'wallet' | 'bank' | 'qr' | 'transfer';
const amountRule = { inputMode: 'decimal' as const, pattern: '[0-9]{1,9}([.][0-9]{1,2})?', required: true };
const dayAfter = (day: string) => new Date(Date.parse(day) + 86_400_000).toISOString().slice(0, 10);

export function Pay() {
  const { t, status, money, digits, date, time, message } = useText();
  const { user } = useMe();
  const load = useLoad<Data>('/my/payments');
  const accounts = useLoad<Account[]>('/my/accounts');
  const [tab, setTab] = useState<Tab>('bill');
  const stop = useAction();
  const tabs: [Tab, string, LucideIcon][] = [['bill', t('Bills'), FileText], ['recharge', t('Recharge'), Smartphone], ['wallet', t('Mobile wallet'), Wallet], ['bank', t('Other bank'), Building2], ['qr', t('Bangla QR'), QrCode], ['transfer', t('On a date'), CalendarClock]];
  const every: Record<string, string> = { once: t('Once'), week: t('Every week'), month: t('Every month') };
  const reload = () => { load.reload(); accounts.reload(); };
  return (
    <Page title={t('Pay')} intro={t('Demo only. No real bill, phone or bank gets this money.')}>
      {user.digital_locked && <Notice tone="bad">{t('Your account is locked. No money can go out until the bank talks to you.')}</Notice>}
      <div role="group" aria-label={t('What to pay')} className="grid grid-cols-3 gap-2 lg:grid-cols-6">{tabs.map(([id, label, Icon]) => (
        <button key={id} type="button" aria-pressed={tab === id} onClick={() => setTab(id)} className={`flex min-h-20 flex-col items-center justify-center gap-1.5 rounded-2xl border px-2 text-sm font-semibold transition active:scale-95 ${tab === id ? 'border-main bg-main text-on-main' : 'border-line bg-card hover:bg-tint'}`}><Icon size={22} aria-hidden />{label}</button>
      ))}</div>
      <Loaded from={{ data: load.data && accounts.data ? { d: load.data, active: accounts.data.filter((a) => a.status === 'active') } : undefined, error: load.error ?? accounts.error, reload }}>{({ d, active }) => (
        <>
          <Card className="max-w-2xl">{active.length ? <PayForm key={tab} tab={tab} data={d} accounts={active} onDone={reload} /> : <p>{t('You have no account yet. Open one to start.')}</p>}</Card>
          {d.schedules.length > 0 && (
            <Card>
              <h2 className="mb-3">{t('Payments on a date')}</h2>{stop.notice}
              <Table rows={d.schedules} columns={[
                { head: t('To'), cell: (s) => <><span className="font-semibold">{s.kind === 'transfer' ? digits(s.to) : t(s.to)}</span><span className="block text-muted">{status(s.kind)} · {every[s.repeat]}</span></> },
                { head: t('Next day'), cell: (s) => (s.status === 'active' ? date(s.next_day) : '') },
                { head: t('Last time'), cell: (s) => s.last_result && (/^[a-z_]+$/.test(s.last_result) ? <Status value={s.last_result} /> : <span className="text-bad">{message(s.last_result)}</span>) },
                { head: t('Amount'), right: true, cell: (s) => <span className="font-semibold">{money(s.amount)}</span> },
                { head: '', right: true, cell: (s) => (s.status === 'active' ? <Button kind="soft" busy={stop.busy} onClick={() => stop.run(async () => { await api.remove(`/my/schedules/${s.id}`); load.reload(); }, t('Stopped.'))}>{t('Stop')}</Button> : <Status value={s.status} />) },
              ]} />
            </Card>
          )}
          <Card>
            <h2 className="mb-3">{t('Your payments')}</h2>
            {d.payments.length ? <Table rows={d.payments} columns={[
              { head: t('Reference'), cell: (p) => <><span className="font-semibold">{digits(p.reference)}</span><span className="block text-muted">{time(p.created_at)}</span></> },
              { head: t('To'), cell: (p) => <>{t(p.name)}<span className="block text-muted">{p.network ? p.network.toUpperCase() : status(p.kind)} · {digits(p.number)}</span></> },
              { head: t('Status'), cell: (p) => <><Status value={p.status} />{p.status === 'processing' && p.ready_day && <span className="mt-1 block text-muted">{t('Arrives {day}', { day: date(p.ready_day) })}</span>}{(p.decision_note || p.risk_reasons[0]) && p.status !== 'completed' && <span className="mt-1 block text-muted">{message(p.decision_note ?? p.risk_reasons[0])}</span>}</> },
              { head: t('Amount'), right: true, cell: (p) => <><span className="font-semibold">{money(p.amount)}</span>{p.fee > 0 && <span className="block text-muted">{t('Fee')}: {money(p.fee)}</span>}</> },
            ]} /> : <p className="text-muted">{t('Nothing to show yet.')}</p>}
          </Card>
        </>
      )}</Loaded>
    </Page>
  );
}

function PayForm({ tab, data, accounts, onDone }: { tab: Tab; data: Data; accounts: Account[]; onDone: () => void }) {
  const { t, money, digits } = useText();
  const [form, setForm] = useState({ accountId: String(accounts[0].id), name: tab === 'bill' ? data.billers[0] : tab === 'bank' ? data.banks[0] : 'Prepaid', number: '', amount: '', network: 'npsb', repeat: tab === 'transfer' ? 'month' : 'now', firstDay: dayAfter(data.today) });
  const [code, setCode] = useState('');
  const [shop, setShop] = useState<{ name: string; city: string; amount: string | null } | null>(null);
  const [key, setKey] = useState('');
  const [asking, setAsking] = useState(false);
  const read = useAction();
  const set = (change: Partial<typeof form>) => setForm({ ...form, ...change });
  const openCode = (text: string) => read.run(async () => { setShop(null); const found = await api.post('/my/qr/read', { code: text }); setCode(text); setShop(found); set({ amount: found.amount ? String(Number(found.amount)) : '' }); });
  const later = form.repeat !== 'now';
  const fee = tab !== 'bank' ? 0 : form.network === 'npsb' ? data.fees.npsb : form.network === 'rtgs' ? data.fees.rtgs : 0;
  const target = tab === 'qr' ? shop?.name ?? '' : tab === 'transfer' ? digits(form.number) : `${tab === 'wallet' ? t('Mobile wallet') : t(form.name)} · ${digits(form.number)}`;
  const send = async (pin: string) => {
    const common = { accountId: Number(form.accountId), amount: form.amount, pin };
    if (tab === 'qr') await api.post('/my/qr/pay', { ...common, code }, key);
    else {
      const body = tab === 'transfer' ? { ...common, kind: tab, toAccountNumber: form.number } : { ...common, kind: tab, number: form.number, ...(tab !== 'wallet' && { name: form.name }), ...(tab === 'bank' && { network: form.network }) };
      if (later) await api.post('/my/schedules', { ...body, repeat: form.repeat, firstDay: form.firstDay });
      else await api.post('/my/payments', body, key);
    }
    set({ amount: '', number: '' }); setShop(null); setCode(''); onDone();
  };
  const numberText: Record<string, [string, string, string]> = {
    bill: [t('Customer number on the bill'), '[0-9\\-]{5,20}', '12345678'], recharge: [t('Mobile number'), '01[3-9][0-9]{8}', '01712345678'], wallet: [t('Wallet mobile number'), '01[3-9][0-9]{8}', '01712345678'],
    bank: [t('Account number at the other bank'), '[0-9]{8,17}', '1234567890'], transfer: [t('Account number in this bank'), '[0-9]{10}', '1000000002'],
  };
  return (
    <>
      <Form onSubmit={() => { setKey(crypto.randomUUID()); setAsking(true); }}>
        {tab === 'qr' && (
          <div className="space-y-3">
            <p>{t('Choose a shop’s code. In a real app the camera reads it.')}</p>
            <div className="flex flex-wrap gap-2">{data.qrs.map((q) => <Button key={q.label} kind="soft" icon={QrCode} busy={read.busy} onClick={() => openCode(q.code)}>{q.label}</Button>)}</div>
            <details><summary className="cursor-pointer text-sm text-muted">{t('Paste the text of a code')}</summary><div className="mt-2 flex items-end gap-2"><Input className="flex-1" label={t('Code text')} value={code} onChange={(e) => { setCode(e.target.value); setShop(null); }} /><Button kind="soft" onClick={() => openCode(code)}>{t('Read')}</Button></div></details>
            {read.notice}
            {shop && <div className="pop rounded-xl bg-tint p-4"><p className="text-sm text-muted">{t('You will pay')}</p><p className="text-lg font-semibold">{shop.name}</p><p className="text-sm">{shop.city}</p></div>}
          </div>
        )}
        {(tab !== 'qr' || shop) && (
          <>
            {tab === 'bill' && <Select label={t('Which bill')} value={form.name} onChange={(e) => set({ name: e.target.value })}>{data.billers.map((b) => <option key={b} value={b}>{t(b)}</option>)}</Select>}
            {tab === 'recharge' && <Select label={t('Kind of number')} value={form.name} onChange={(e) => set({ name: e.target.value })}><option value="Prepaid">{t('Prepaid')}</option><option value="Postpaid">{t('Postpaid')}</option></Select>}
            {tab === 'bank' && (
              <>
                <Select label={t('Bank')} value={form.name} onChange={(e) => set({ name: e.target.value })}>{data.banks.map((b) => <option key={b}>{b}</option>)}</Select>
                <Select label={t('How fast')} value={form.network} onChange={(e) => set({ network: e.target.value })}>
                  <option value="npsb">{t('NPSB: at once, fee {fee}', { fee: money(data.fees.npsb) })}</option><option value="beftn">{t('BEFTN: next working day, free')}</option><option value="rtgs">{t('RTGS: at once, from {min}, fee {fee}', { min: money(data.rtgsMin), fee: money(data.fees.rtgs) })}</option>
                </Select>
              </>
            )}
            {numberText[tab] && <Input label={numberText[tab][0]} value={form.number} onChange={(e) => set({ number: e.target.value })} inputMode="numeric" pattern={numberText[tab][1]} placeholder={numberText[tab][2]} required />}
            <Input label={t('Amount in taka')} value={form.amount} onChange={(e) => set({ amount: e.target.value })} readOnly={tab === 'qr' && !!shop?.amount} {...amountRule} hint={tab === 'qr' && shop?.amount ? t('The shop set this amount.') : undefined} />
            <Select label={t('Pay from')} value={form.accountId} onChange={(e) => set({ accountId: e.target.value })}>{accounts.map((a) => <option key={a.id} value={a.id}>{digits(a.account_number)} · {money(a.balance)}</option>)}</Select>
            {tab !== 'qr' && (
              <div className="grid gap-4 sm:grid-cols-2">
                <Select label={t('When')} value={form.repeat} onChange={(e) => set({ repeat: e.target.value })}>{tab !== 'transfer' && <option value="now">{t('Now')}</option>}<option value="once">{t('Once, on a date')}</option><option value="week">{t('Every week')}</option><option value="month">{t('Every month')}</option></Select>
                {later && <Input label={t('First day')} type="date" min={dayAfter(data.today)} value={form.firstDay} onChange={(e) => set({ firstDay: e.target.value })} required />}
              </div>
            )}
            <Button type="submit">{t('Check and continue')}</Button>
          </>
        )}
      </Form>
      {asking && (
        <PinDialog title={later ? t('Save this payment?') : t('Pay this?')} confirm={later ? t('Save') : t('Pay')} done={later ? t('Saved. The bank pays it on that day.') : t('Sent. See the status below.')} onClose={() => setAsking(false)} onConfirm={send}>
          <dl className="space-y-1 rounded-xl bg-tint p-4"><div className="flex justify-between gap-4"><dt className="text-muted">{t('To')}</dt><dd className="text-right font-semibold">{target}</dd></div><div className="flex justify-between gap-4"><dt className="text-muted">{t('Amount')}</dt><dd className="font-semibold">{money(Math.round(Number(form.amount) * 100))}</dd></div>{fee > 0 && <div className="flex justify-between gap-4"><dt className="text-muted">{t('Fee')}</dt><dd>{money(fee)}</dd></div>}</dl>
        </PinDialog>
      )}
    </>
  );
}
