import { useState } from 'react';
import { api, useLoad } from '../api';
import { useText } from '../text';
import { Badge, Button, Card, Loaded, Page, ReasonDialog, Table, useAction } from '../ui';

type Held = { id: number; reference: string; path: 'transfers' | 'payments'; amount: number; note: string; risk_reasons: string[]; created_at: string; customer: string; way: string };
export function HeldTransfers() {
  const { t, money, digits, time, message } = useText();
  const transfers = useLoad<any[]>('/staff/risk/transfers');
  const payments = useLoad<any[]>('/staff/risk/payments');
  const reload = () => { transfers.reload(); payments.reload(); };
  const [asking, setAsking] = useState<{ row: Held; approve: boolean } | null>(null);
  const rows: Held[] | undefined = transfers.data && payments.data && [
    ...transfers.data.map((r) => ({ ...r, path: 'transfers', reference: `TRF-${String(r.id).padStart(6, '0')}`, way: `${r.from_account} → ${r.to_account}` })),
    ...payments.data.map((r) => ({ ...r, path: 'payments', way: `${t(r.name)} ${r.number}` })),
  ].sort((a, b) => a.created_at.localeCompare(b.created_at));
  return (
    <Page title={t('Safety checks')} intro={t('These transfers look unusual. Call the customer first. No money has moved yet.')}>
      <Loaded from={{ data: rows, error: transfers.error ?? payments.error, reload }} empty={t('Nothing is waiting.')}>{(list) => (
        <div className="space-y-4">{list.map((r) => (
          <Card key={r.reference}>
            <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-4">
              <div><p className="text-2xl font-semibold tabular-nums">{money(r.amount)}</p><p>{r.customer} · {digits(r.way)}</p><p className="text-sm text-muted">{digits(r.reference)} · {time(r.created_at)}{r.note && ` · ${r.note}`}</p><div className="mt-3 flex flex-wrap gap-2">{r.risk_reasons.map((x) => <Badge key={x} tone="warn">{message(x)}</Badge>)}</div></div>
              <div className="flex gap-2"><Button onClick={() => setAsking({ row: r, approve: true })}>{t('Release')}</Button><Button kind="danger" onClick={() => setAsking({ row: r, approve: false })}>{t('Stop it')}</Button></div>
            </div>
          </Card>
        ))}</div>
      )}</Loaded>
      {asking && <ReasonDialog title={asking.approve ? t('Release this transfer') : t('Stop this transfer')} detail={`${asking.row.customer} · ${money(asking.row.amount)}`} confirm={asking.approve ? t('Release') : t('Stop it')} danger={!asking.approve} onClose={() => setAsking(null)}
        onConfirm={async (note) => { await api.post(`/staff/risk/${asking.row.path}/${asking.row.id}/decision`, { approve: asking.approve, note }); reload(); }} />}
    </Page>
  );
}

export function LockedAndLogins() {
  const { t, count, time } = useText();
  const locked = useLoad<{ id: number; full_name: string; email: string }[]>('/staff/risk/locked-customers');
  const failed = useLoad<{ id?: number; email: string; failures: number; addresses: number; last_try: string }[]>('/staff/risk/failed-logins');
  const [asking, setAsking] = useState<{ id: number; full_name: string } | null>(null);
  return (
    <Page title={t('Locks and logins')}>
      <Card>
        <h2 className="mb-3">{t('Customers who locked their account')}</h2>
        <Loaded from={locked} empty={t('Nobody is locked.')}>{(rows) => <Table rows={rows} columns={[{ head: t('Customer'), cell: (r) => <><span className="font-semibold">{r.full_name}</span><span className="block text-muted">{r.email}</span></> }, { head: '', right: true, cell: (r) => <Button onClick={() => setAsking(r)}>{t('Unlock')}</Button> }]} />}</Loaded>
      </Card>
      <Card>
        <h2 className="mb-3">{t('Wrong passwords in the last 24 hours')}</h2>
        <Loaded from={failed} empty={t('Nothing to show yet.')}>{(rows) => <Table rows={rows} columns={[{ head: t('Email'), cell: (r) => r.email }, { head: t('Wrong tries'), right: true, cell: (r) => count(r.failures) }, { head: t('Different places'), right: true, cell: (r) => <span className={r.addresses > 2 ? 'font-semibold text-bad' : ''}>{count(r.addresses)}</span> }, { head: t('Last try'), right: true, cell: (r) => time(r.last_try) }]} />}</Loaded>
      </Card>
      {asking && <ReasonDialog title={t('Unlock this customer')} detail={asking.full_name} confirm={t('Unlock')} onClose={() => setAsking(null)} onConfirm={async (note) => { await api.post(`/staff/risk/customers/${asking.id}/unlock`, { note }); locked.reload(); }} />}
    </Page>
  );
}

type Service = { name: string; is_active: boolean; message: string; updated_at: string };
export function Services() {
  const { t, status } = useText();
  const load = useLoad<Service[]>('/services');
  const [asking, setAsking] = useState<Service | null>(null);
  const action = useAction();
  return (
    <Page title={t('Services')} intro={t('During an attack, pause only the service at risk. The rest of the bank keeps working.')}>
      {action.notice}
      <Loaded from={load}>{(rows) => (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">{rows.map((s) => (
          <Card key={s.name}>
            <div className="flex items-start justify-between"><h2>{status(s.name)}</h2><Badge tone={s.is_active ? 'good' : 'bad'}>{s.is_active ? t('Working') : t('Paused')}</Badge></div>
            <p className="my-3 min-h-12 text-sm text-muted">{s.message || (s.is_active ? t('Customers can use this service.') : '')}</p>
            {s.is_active ? <Button kind="danger" onClick={() => setAsking(s)}>{t('Pause')}</Button> : <Button busy={action.busy} onClick={() => action.run(async () => { await api.post(`/staff/risk/services/${s.name}`, { isActive: true }); load.reload(); }, t('Service is working again.'))}>{t('Start again')}</Button>}
          </Card>
        ))}</div>
      )}</Loaded>
      {asking && <ReasonDialog title={t('Pause this service')} detail={t('Customers will see your reason as the message.')} confirm={t('Pause')} danger onClose={() => setAsking(null)} onConfirm={async (message) => { await api.post(`/staff/risk/services/${asking.name}`, { isActive: false, message: message.slice(0, 200) }); load.reload(); }} />}
    </Page>
  );
}
