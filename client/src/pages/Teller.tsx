import { useState } from 'react';
import { api, useLoad } from '../api';
import { useText } from '../text';
import { Badge, Button, Card, Dialog, Form, Input, Loaded, Notice, Page, Status, Table, useAction } from '../ui';

type Drawer = { drawer: { id: number; opening_cash: number; expected: number; opened_at: string } | null; requests: { id: number; kind: string; amount: number; status: string; created_at: string; account_number: string }[] };
type Found = { account_number: string; full_name: string; type: string; status: string; balance: number; digital_locked: boolean };
const cashPattern = { inputMode: 'decimal' as const, pattern: '[0-9]{1,9}([.][0-9]{1,2})?', required: true };

export function CashDesk() {
  const { t, status, money, digits, time } = useText();
  const load = useLoad<Drawer>('/staff/drawer');
  const [cash, setCash] = useState('');
  const [number, setNumber] = useState('');
  const [found, setFound] = useState<Found | null>(null);
  const [form, setForm] = useState({ kind: 'deposit', amount: '', note: '', key: crypto.randomUUID() });
  const [counting, setCounting] = useState(false);
  const [counted, setCounted] = useState<{ expected: number; counted: number; difference: number } | null>(null);
  const drawer = useAction(), find = useAction(), move = useAction();

  const look = () => find.run(async () => { setFound(null); setFound(await api.get(`/staff/accounts/lookup/${number}`)); });
  const submit = () => move.run(async () => {
    const done = await api.post('/staff/cash', { kind: form.kind, accountNumber: found!.account_number, amount: form.amount, note: form.note }, form.key);
    setForm({ kind: form.kind, amount: '', note: '', key: crypto.randomUUID() }); load.reload();
    setFound(await api.get(`/staff/accounts/lookup/${found!.account_number}`));
    return done;
  }, t('Done. The customer has an alert.'));

  return (
    <Page title={t('Cash desk')} intro={t('Every note goes through your drawer. The customer gets an alert straight away.')}>
      <Loaded from={load}>{({ drawer: open, requests }) => !open ? (
        <Card className="max-w-md">
          <h2 className="mb-3">{t('Open your cash drawer')}</h2>
          <Form onSubmit={() => drawer.run(async () => { await api.post('/staff/drawer/open', { openingCash: cash }); setCash(''); load.reload(); }, t('Drawer opened.'))}>
            <Input label={t('Cash in the drawer now')} value={cash} onChange={(e) => setCash(e.target.value)} {...cashPattern} />
            {drawer.notice}<Button type="submit" busy={drawer.busy}>{t('Open drawer')}</Button>
          </Form>
        </Card>
      ) : (
        <>
          <Card>
            <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-4">
              <div className="flex flex-wrap gap-x-12 gap-y-3">
                <div><div className="text-sm text-muted">{t('Cash that should be in the drawer')}</div><div className="text-3xl font-semibold tabular-nums">{money(open.expected)}</div></div>
                <div><div className="text-sm text-muted">{t('Opened with')}</div><div className="mt-1 text-xl tabular-nums">{money(open.opening_cash)}</div></div>
              </div>
              <Button kind="soft" onClick={() => { setCash(''); setCounting(true); }}>{t('Count and close')}</Button>
            </div>
          </Card>
          <div className="grid items-start gap-5 lg:grid-cols-2">
            <Card>
              <h2 className="mb-3">{t('1. Find the account')}</h2>
              <Form onSubmit={look}>
                <Input label={t('Account number')} value={number} onChange={(e) => setNumber(e.target.value)} inputMode="numeric" pattern="[0-9]{10}" maxLength={10} required hint={t('Demo accounts: {a} and {b}', { a: digits('1000000001'), b: digits('1000000002') })} />
                {find.notice}<Button type="submit" kind="soft" busy={find.busy}>{t('Find')}</Button>
              </Form>
              {found && <div className="pop mt-4 rounded-xl bg-tint p-4"><div className="flex justify-between"><span className="text-lg font-semibold">{found.full_name}</span><Status value={found.status} /></div><div className="text-muted">{status(found.type)} · {digits(found.account_number)}</div><div className="mt-1 text-xl font-semibold tabular-nums">{money(found.balance)}</div></div>}
            </Card>
            <Card>
              <h2 className="mb-3">{t('2. Take or give cash')}</h2>
              <Form onSubmit={submit}>
                <div className="grid grid-cols-2 gap-1 rounded-xl bg-tint p-1">{['deposit', 'withdrawal'].map((k) => (
                  <button key={k} type="button" aria-pressed={form.kind === k} onClick={() => setForm({ ...form, kind: k, key: crypto.randomUUID() })} className={`rounded-lg py-2 text-sm font-semibold ${form.kind === k ? 'bg-main text-on-main' : 'text-main-text'}`}>{status(k)}</button>
                ))}</div>
                <Input label={t('Amount in taka')} value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value, key: crypto.randomUUID() })} {...cashPattern} hint={t('Above {amount} waits for the manager.', { amount: money(100_000_00) })} />
                <Input label={t('Note (optional)')} value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} maxLength={140} />
                {move.notice}
                <Button type="submit" busy={move.busy} disabled={!found}>{form.kind === 'deposit' ? t('Take the deposit') : t('Give the cash')}</Button>
              </Form>
            </Card>
          </div>
          <Card>
            <h2 className="mb-3">{t('In this drawer today')}</h2>
            {requests.length ? <Table rows={requests} columns={[
              { head: t('Receipt'), cell: (r) => <><span className="font-semibold">CSH-{digits(String(r.id).padStart(6, '0'))}</span><span className="block text-muted">{time(r.created_at)}</span></> },
              { head: t('Account'), cell: (r) => digits(r.account_number) },
              { head: t('Type'), cell: (r) => status(r.kind) },
              { head: t('Status'), cell: (r) => <Status value={r.status} /> },
              { head: t('Amount'), right: true, cell: (r) => money(r.amount) },
            ]} /> : <p className="text-muted">{t('Nothing to show yet.')}</p>}
          </Card>
        </>
      )}</Loaded>
      {counting && (
        <Dialog title={t('Count and close')} onClose={() => setCounting(false)}>
          <Form onSubmit={() => drawer.run(async () => { setCounted(await api.post('/staff/drawer/close', { countedCash: cash })); setCounting(false); setCash(''); load.reload(); })}>
            <Input label={t('Cash you counted')} value={cash} onChange={(e) => setCash(e.target.value)} {...cashPattern} autoFocus hint={t('If it does not match, the manager will see the difference.')} />
            {drawer.notice}<Button type="submit" busy={drawer.busy}>{t('Close drawer')}</Button>
          </Form>
        </Dialog>
      )}
      {counted && (
        <Dialog title={t('Drawer closed')} onClose={() => setCounted(null)}>
          <div className="space-y-3">
            <p>{t('Expected {a}, counted {b}.', { a: money(counted.expected), b: money(counted.counted) })}</p>
            {counted.difference ? <Notice tone="bad">{t('Difference')}: {money(counted.difference)}</Notice> : <Badge tone="good">{t('It matches exactly')}</Badge>}
          </div>
        </Dialog>
      )}
    </Page>
  );
}
