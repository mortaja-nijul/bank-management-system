import { CalendarDays } from 'lucide-react';
import { useState } from 'react';
import { useMe } from '../App';
import { api, useLoad } from '../api';
import { useText } from '../text';
import { CreditButton } from './CreditHistory';
import { Badge, Button, Card, Dialog, Form, Input, Loaded, Page, ReasonDialog, Status, Table, TextArea, useAction } from '../ui';

const names: Record<string, string> = { teesta: 'Teesta Classic', barendra: 'Barendra Gold', kanchan: 'Kanchan Platinum' };
export type CardApplication = { id: number; user_id: number; product: string; work: string; monthly_income: number; monthly_debt: number; requested_limit: number; approved_limit: number | null; status: string; officer_note: string | null; created_at: string; customer: string; age: number; average_monthly_income: number; clean_history: boolean };
export const productName = (id: string) => names[id] ?? id;

export function CardApplications() {
  const { t, money, digits, date } = useText();
  const { user } = useMe();
  const load = useLoad<CardApplication[]>('/staff/cards/applications');
  const [asking, setAsking] = useState<{ row: CardApplication; approve: boolean } | null>(null);
  const [form, setForm] = useState({ limit: '', note: '' });
  const action = useAction();
  const open = (row: CardApplication, approve: boolean) => { setForm({ limit: String(row.requested_limit / 100), note: '' }); setAsking({ row, approve }); };
  return (
    <Page title={t('Card applications')} intro={t('You can approve a limit up to {amount}. A higher limit also needs the manager.', { amount: money(200_000_00) })}>
      <Loaded from={load} empty={t('Nothing is waiting.')}>{(rows) => <div className="space-y-4">{[...rows].sort((a, b) => Number(b.status === 'submitted') - Number(a.status === 'submitted')).map((a) => (
        <Card key={a.id}>
          <div className="flex items-start justify-between gap-4"><div><h2 className="text-lg">{a.customer}</h2><p className="text-muted">{productName(a.product)} · {date(a.created_at)}</p></div><Status value={a.status} /></div>
          <dl className="mt-4 grid grid-cols-2 gap-4 lg:grid-cols-4">{[
            [t('Limit asked for'), money(a.requested_limit)], [t('Income they told us'), money(a.monthly_income)], [t('Average money in, each month'), money(a.average_monthly_income)], [t('Debt each month'), money(a.monthly_debt)], [t('Age'), digits(a.age)],
          ].map(([k, v]) => <div key={k}><dt className="text-sm text-muted">{k}</dt><dd className="font-semibold tabular-nums">{v}</dd></div>)}<div><dt className="text-sm text-muted">{t('Credit history')}</dt><dd><Badge tone={a.clean_history ? 'good' : 'bad'}>{a.clean_history ? t('Clean') : t('Late payments')}</Badge></dd></div></dl>
          {a.average_monthly_income < a.monthly_income / 2 && <p className="mt-3 rounded-xl bg-warn-tint px-4 py-3 text-sm text-warn">{t('Much less money comes in than the income they told us. Ask for proof.')}</p>}
          {a.officer_note && <p className="mt-3 rounded-xl bg-tint px-4 py-3 text-sm">{t('Officer’s note')}: {a.officer_note}</p>}
          <div className="mt-4 flex flex-wrap gap-2">{user.role === 'card_officer' && a.status === 'submitted' && <><Button onClick={() => open(a, true)}>{t('Approve')}</Button><Button kind="danger" onClick={() => open(a, false)}>{t('Decline')}</Button></>}<CreditButton userId={a.user_id} name={a.customer} /></div>
        </Card>
      ))}</div>}</Loaded>
      {asking && (
        <Dialog title={asking.approve ? t('Approve this card') : t('Decline this card')} onClose={() => setAsking(null)}>
          <Form onSubmit={() => action.run(async () => { await api.post(`/staff/cards/applications/${asking.row.id}/review`, { approve: asking.approve, ...form }); setAsking(null); load.reload(); }, t('Done.'))}>
            <p className="text-muted">{asking.row.customer}</p>
            {asking.approve && <Input label={t('Limit to give')} value={form.limit} onChange={(e) => setForm({ ...form, limit: e.target.value })} inputMode="decimal" pattern="[0-9]{1,9}([.][0-9]{1,2})?" required />}
            <TextArea label={t('Reason')} value={form.note} onChange={(note) => setForm({ ...form, note })} required minLength={5} maxLength={500} />
            {action.notice}<Button type="submit" kind={asking.approve ? 'main' : 'danger'} busy={action.busy}>{asking.approve ? t('Approve') : t('Decline')}</Button>
          </Form>
        </Dialog>
      )}
    </Page>
  );
}

type Dispute = { id: number; reason: string; status: string; answer: string | null; answer_by: string; amount: number; shop: string; day: string; last4: string; customer: string };
export function CardDisputes() {
  const { t, money, digits, date } = useText();
  const load = useLoad<Dispute[]>('/staff/cards/disputes');
  const [asking, setAsking] = useState<{ row: Dispute; approve: boolean } | null>(null);
  return (
    <Page title={t('Wrong charges')} intro={t('Ask the shop for proof. The customer must get an answer within 30 days.')}>
      <Loaded from={load} empty={t('Nothing is waiting.')}>{(rows) => <div className="space-y-4">{rows.map((d) => (
        <Card key={d.id}>
          <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-4">
            <div><p className="text-2xl font-semibold tabular-nums">{money(d.amount)}</p><p>{d.shop} · {date(d.day)}</p><p className="text-sm text-muted">{d.customer} · •••• {digits(d.last4)}</p><p className="mt-2">“{d.reason}”</p>{d.answer && <p className="mt-2 text-sm text-muted">{d.answer}</p>}</div>
            {d.status === 'open' ? <div className="sm:text-right"><div className="flex flex-wrap gap-2"><Button onClick={() => setAsking({ row: d, approve: true })}>{t('Return the money')}</Button><Button kind="soft" onClick={() => setAsking({ row: d, approve: false })}>{t('Keep the charge')}</Button></div><p className="mt-2 text-sm text-muted">{t('Answer by {time}', { time: date(d.answer_by) })}</p></div> : <Badge tone={d.status === 'accepted' ? 'good' : 'bad'}>{d.status === 'accepted' ? t('Money returned') : t('Charge stays')}</Badge>}
          </div>
        </Card>
      ))}</div>}</Loaded>
      {asking && <ReasonDialog title={asking.approve ? t('Return the money') : t('Keep the charge')} detail={`${asking.row.customer} · ${money(asking.row.amount)}`} confirm={asking.approve ? t('Return the money') : t('Keep the charge')} danger={!asking.approve} onClose={() => setAsking(null)}
        onConfirm={(note) => api.post(`/staff/cards/disputes/${asking.row.id}/decision`, { approve: asking.approve, note }).then(load.reload)} />}
    </Page>
  );
}

type Row = { id: number; customer: string; product: string; last4: string; status: string; credit_limit: number; balance: number; next_bill_day: string; last_bill: string | null };
export function AllCards() {
  const { t, money, digits, date } = useText();
  const { user } = useMe();
  const load = useLoad<Row[]>('/staff/cards');
  return (
    <Page title={t('All cards')} intro={t('Only the last 4 digits are kept. Nobody in the bank can see a full card number.')}>
      {user.role !== 'auditor' && <DemoCalendar onMove={load.reload} />}
      <Card><Loaded from={load} empty={t('No cards yet.')}>{(rows) => <Table rows={rows} columns={[
        { head: t('Customer'), cell: (r) => <><span className="font-semibold">{r.customer}</span><span className="block text-muted">{productName(r.product)} · •••• {digits(r.last4)}</span></> },
        { head: t('Status'), cell: (r) => <Status value={r.status} /> }, { head: t('Last bill'), cell: (r) => r.last_bill ? <Status value={r.last_bill} /> : '' }, { head: t('Next bill'), cell: (r) => date(r.next_bill_day) },
        { head: t('Limit'), right: true, cell: (r) => money(r.credit_limit) }, { head: t('Owed in total'), right: true, cell: (r) => money(r.balance) },
      ]} />}</Loaded></Card>
    </Page>
  );
}

/** Lets people see next month without waiting a month. */
function DemoCalendar({ onMove }: { onMove: () => void }) {
  const { t, date, digits } = useText();
  const load = useLoad<{ today: string; canMove: boolean }>('/staff/cards/calendar');
  const action = useAction();
  if (!load.data?.canMove) return null;
  const move = (days: number) => action.run(async () => { await api.post('/staff/cards/calendar', { days }); load.reload(); onMove(); }, t('The bank’s date has moved.'));
  return (
    <Card><div className="flex flex-wrap items-center justify-between gap-4">
      <div className="flex items-center gap-3"><CalendarDays size={28} className="shrink-0 text-main-text" aria-hidden /><div><h2>{t('Bank date')}: {date(load.data.today)}</h2><p className="text-sm text-muted">{t('Demo only. Move the date to see new bills, auto-pay, interest and late fees.')}</p></div></div>
      <div className="flex gap-2">{[1, 7, 31].map((d) => <Button key={d} kind="soft" busy={action.busy} onClick={() => move(d)}>{d === 1 ? t('+1 day') : t('+{n} days', { n: digits(d) })}</Button>)}</div>
    </div>{action.notice}</Card>
  );
}

export function DebitRequests() {
  const { t, digits, date } = useText();
  const load = useLoad<{ id: number; customer: string; account: string; last4: string | null; status: string; created_at: string }[]>('/staff/debit-cards');
  const action = useAction();
  const decide = (id: number, approve: boolean) => action.run(async () => { await api.post(`/staff/debit-cards/${id}/decision`, { approve }); load.reload(); }, t('Done.'));
  return (
    <Page title={t('Debit cards')} intro={t('A new card starts switched off. The customer activates it with their PIN.')}>
      {action.notice}
      <Card><Loaded from={load} empty={t('Nothing is waiting.')}>{(rows) => <Table rows={rows} columns={[
        { head: t('Customer'), cell: (r) => <><span className="font-semibold">{r.customer}</span><span className="block text-muted">{t('Account')} •••• {digits(r.account)}</span></> },
        { head: t('Date'), cell: (r) => date(r.created_at) }, { head: t('Card'), cell: (r) => r.last4 && `•••• ${digits(r.last4)}` }, { head: t('Status'), cell: (r) => <Status value={r.status} /> },
        { head: '', right: true, cell: (r) => r.status === 'requested' ? <span className="flex justify-end gap-2"><Button busy={action.busy} onClick={() => decide(r.id, true)}>{t('Give card')}</Button><Button kind="soft" busy={action.busy} onClick={() => decide(r.id, false)}>{t('Decline')}</Button></span> : null },
      ]} />}</Loaded></Card>
    </Page>
  );
}
