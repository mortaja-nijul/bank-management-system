import { useState } from 'react';
import { api, useLoad } from '../api';
import { useText } from '../text';
import { Badge, Button, Card, Loaded, Page, ReasonDialog, Status, Table, useAction } from '../ui';
import { CreditButton, type Papers } from './CreditHistory';
import { productName, type CardApplication } from './CardOffice';
import type { StaffAccount, StaffLoan } from './StaffShared';

type Cash = { id: number; kind: string; amount: number; note: string; created_at: string; account_number: string; teller: string };

export function Approvals() {
  const { t, status, money, digits, date } = useText();
  const accounts = useLoad<StaffAccount[]>('/staff/accounts?status=pending');
  const cash = useLoad<Cash[]>('/staff/cash/pending');
  const loans = useLoad<StaffLoan[]>('/staff/loans');
  const cards = useLoad<CardApplication[]>('/staff/cards/applications');
  const papers = useLoad<(Papers & { id: number; customer: string })[]>('/staff/kyc');
  const [checking, setChecking] = useState<{ id: number; customer: string; approve: boolean } | null>(null);
  const action = useAction();
  const [asking, setAsking] = useState<{ account: StaffAccount; status: 'active' | 'closed' } | null>(null);
  const decide = (path: string, approve: boolean, reload: () => void) => action.run(async () => { await api.post(path, { approve }); reload(); }, approve ? t('Approved.') : t('Rejected.'));
  const buttons = (yes: () => void, no: () => void) => <span className="flex justify-end gap-2"><Button busy={action.busy} onClick={yes}>{t('Approve')}</Button><Button kind="soft" busy={action.busy} onClick={no}>{t('Reject')}</Button></span>;
  return (
    <Page title={t('Approvals')} intro={t('One person asks and another person approves. That is why these come to you.')}>
      {action.notice}
      <Card>
        <h2 className="mb-3">{t('Large cash')}</h2>
        <Loaded from={cash} empty={t('Nothing is waiting.')}>{(rows) => <Table rows={rows} columns={[
          { head: t('Request'), cell: (r) => <><span className="font-semibold">{status(r.kind)}</span><span className="block text-muted">{r.note}</span></> },
          { head: t('Account'), cell: (r) => digits(r.account_number) }, { head: t('Teller'), cell: (r) => r.teller },
          { head: t('Amount'), right: true, cell: (r) => <span className="font-semibold">{money(r.amount)}</span> },
          { head: '', right: true, cell: (r) => buttons(() => decide(`/staff/cash/${r.id}/decision`, true, cash.reload), () => decide(`/staff/cash/${r.id}/decision`, false, cash.reload)) },
        ]} />}</Loaded>
      </Card>
      <Card>
        <h2 className="mb-3">{t('Loans checked by the loan officer')}</h2>
        <Loaded from={{ ...loans, data: loans.data?.filter((l) => l.status === 'recommended') }} empty={t('Nothing is waiting.')}>{(rows) => <Table rows={rows} columns={[
          { head: t('Customer'), cell: (r) => <><span className="font-semibold">{r.customer}</span><span className="block text-muted">{r.purpose}</span><span className="mt-2 block"><CreditButton userId={r.user_id} name={r.customer} /></span></> },
          { head: t('Officer’s note'), cell: (r) => r.officer_note },
          { head: t('Amount'), right: true, cell: (r) => <><span className="font-semibold">{money(r.principal)}</span><span className="block text-muted">{t('{n} months', { n: digits(r.months) })}</span></> },
          { head: '', right: true, cell: (r) => buttons(() => decide(`/staff/loans/${r.id}/decision`, true, loans.reload), () => decide(`/staff/loans/${r.id}/decision`, false, loans.reload)) },
        ]} />}</Loaded>
      </Card>
      <Card>
        <h2 className="mb-3">{t('Large card limits')}</h2>
        <Loaded from={{ ...cards, data: cards.data?.filter((c) => c.status === 'recommended') }} empty={t('Nothing is waiting.')}>{(rows) => <Table rows={rows} columns={[
          { head: t('Customer'), cell: (r) => <><span className="font-semibold">{r.customer}</span><span className="block text-muted">{productName(r.product)}</span><span className="mt-2 block"><CreditButton userId={r.user_id} name={r.customer} /></span></> },
          { head: t('Officer’s note'), cell: (r) => r.officer_note },
          { head: t('Limit'), right: true, cell: (r) => <><span className="font-semibold">{money(r.approved_limit ?? 0)}</span><span className="block text-muted">{t('Income they told us')}: {money(r.monthly_income)}</span><span className="block text-muted">{t('Average money in, each month')}: {money(r.average_monthly_income)}</span></> },
          { head: '', right: true, cell: (r) => buttons(() => decide(`/staff/cards/applications/${r.id}/decision`, true, cards.reload), () => decide(`/staff/cards/applications/${r.id}/decision`, false, cards.reload)) },
        ]} />}</Loaded>
      </Card>
      <Card>
        <h2 className="mb-3">{t('Customer papers')}</h2>
        <Loaded from={papers} empty={t('Nothing is waiting.')}>{(rows) => <Table rows={rows} columns={[
          { head: t('Customer'), cell: (r) => <><span className="font-semibold">{r.customer}</span><span className="block text-muted">{date(r.birth_date)} · {digits(r.phone)}</span></> },
          { head: t('Address'), cell: (r) => <>{r.address}<span className="block text-muted">{r.occupation} · {t('National ID')} •••• {digits(r.nid_last4)}</span></> },
          { head: t('Nominee'), cell: (r) => <>{r.nominee_name}<span className="block text-muted">{t(r.nominee_relation)}</span></> },
          { head: '', right: true, cell: (r) => buttons(() => setChecking({ ...r, approve: true }), () => setChecking({ ...r, approve: false })) },
        ]} />}</Loaded>
      </Card>
      <Card>
        <h2 className="mb-3">{t('New accounts')}</h2>
        <Loaded from={accounts} empty={t('Nothing is waiting.')}>{(rows) => <Table rows={rows} columns={[
          { head: t('Customer'), cell: (r) => <><span className="font-semibold">{r.full_name}</span><span className="block text-muted">{r.email}</span></> },
          { head: t('Type'), cell: (r) => <>{status(r.type)}<span className="block text-muted">{t(r.branch)} · {date(r.created_at)}</span></> }, { head: t('Papers'), cell: (r) => (r.papers === 'missing' ? <Badge tone="bad">{t('Not sent yet')}</Badge> : <Status value={r.papers} />) },
          { head: '', right: true, cell: (r) => buttons(() => setAsking({ account: r, status: 'active' }), () => setAsking({ account: r, status: 'closed' })) },
        ]} />}</Loaded>
      </Card>
      {checking && <ReasonDialog title={checking.approve ? t('Approve these papers') : t('Send these papers back')} detail={checking.customer} confirm={checking.approve ? t('Approve') : t('Send back')} danger={!checking.approve}
        onClose={() => setChecking(null)} onConfirm={async (note) => { await api.post(`/staff/kyc/${checking.id}/decision`, { approve: checking.approve, note }); papers.reload(); accounts.reload(); }} />}
      {asking && <ReasonDialog title={asking.status === 'active' ? t('Approve this account') : t('Reject this account')} detail={asking.account.full_name} confirm={asking.status === 'active' ? t('Approve') : t('Reject')} danger={asking.status === 'closed'}
        onClose={() => setAsking(null)} onConfirm={async (reason) => { await api.post(`/staff/accounts/${asking.account.id}/status`, { status: asking.status, reason }); accounts.reload(); }} />}
    </Page>
  );
}

type Drawer = { id: number; teller: string; opening_cash: number; expected: number; counted: number | null; difference: number | null; opened_at: string; closed_at: string | null; review_note: string | null };
export function Drawers() {
  const { t, money, time } = useText();
  const load = useLoad<Drawer[]>('/staff/drawers');
  const [reviewing, setReviewing] = useState<Drawer | null>(null);
  return (
    <Page title={t('Cash drawers')} intro={t('The system knows how much cash each drawer should hold. A difference shows here the same day.')}>
      <Card>
        <Loaded from={load} empty={t('Nothing to show yet.')}>{(rows) => <Table rows={rows} columns={[
          { head: t('Teller'), cell: (r) => <><span className="font-semibold">{r.teller}</span><span className="block text-muted">{time(r.opened_at)}</span></> },
          { head: t('Should be'), right: true, cell: (r) => money(r.expected) },
          { head: t('Counted'), right: true, cell: (r) => r.counted === null ? <Badge>{t('Open now')}</Badge> : money(r.counted) },
          { head: t('Difference'), right: true, cell: (r) => r.difference === null ? '' : r.difference ? <span className="font-semibold text-bad">{money(r.difference)}</span> : <Badge tone="good">{t('Matches')}</Badge> },
          { head: '', right: true, cell: (r) => r.difference && !r.review_note ? <Button onClick={() => setReviewing(r)}>{t('Review')}</Button> : <span className="text-muted">{r.review_note}</span> },
        ]} />}</Loaded>
      </Card>
      {reviewing && <ReasonDialog title={t('Review the difference')} detail={`${reviewing.teller}: ${money(reviewing.difference!)}`} confirm={t('Save review')} onClose={() => setReviewing(null)}
        onConfirm={async (note) => { await api.post(`/staff/drawers/${reviewing.id}/review`, { note }); load.reload(); }} />}
    </Page>
  );
}
