import { ArrowRightLeft, FileDown, Lock, Plus } from 'lucide-react';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useMe } from '../App';
import { api, useLoad } from '../api';
import { useText } from '../text';
import { openStatement } from '../transport';
import { useBranches } from './CreditHistory';
import { Button, Card, Dialog, Form, Loaded, Notice, Page, Select, Status, Table, useAction } from '../ui';

export type Account = { id: number; account_number: string; type: string; status: string; balance: number; branch: string };
type Entry = { id: number; amount: number; balance_after: number; created_at: string; transaction_id: number; kind: string; note: string; other_account: string };

function Spending({ accountId }: { accountId: number }) {
  const { t, month, money } = useText();
  const load = useLoad<{ month: string; money_in: number; money_out: number }[]>(`/my/accounts/${accountId}/spending`);
  return (
    <Card>
      <h2>{t('Money out each month')}</h2>
      <Loaded from={load} empty={t('Nothing to show yet.')}>{(rows) => {
        const last = rows.slice(-6);
        const top = Math.max(...last.map((r) => r.money_out), 1);
        return (
          <div className="mt-4 flex h-40 gap-1.5 sm:gap-3">
            {last.map((r) => (
              <div key={r.month} className="flex min-w-0 flex-1 flex-col justify-end text-center" title={money(r.money_out)}>
                <span className="text-xs tabular-nums text-muted">{money(r.money_out).split('.')[0].replace('\u00a0', ' ')}</span>
                <span className="mt-1 rounded-t-lg bg-main" style={{ height: `${(r.money_out / top) * 65}%` }} />
                <span className="mt-1 text-xs text-muted">{month(r.month)}</span>
              </div>
            ))}
          </div>
        );
      }}</Loaded>
    </Card>
  );
}

const useEntryColumns = () => {
  const { t, status, money, date, digits } = useText();
  return [
    { head: t('Date'), cell: (e: Entry) => <span className="whitespace-nowrap">{date(e.created_at)}</span> },
    { head: t('Details'), cell: (e: Entry) => <><span className="font-semibold">{e.note || status(e.kind)}</span><span className="block text-muted">{status(e.kind)} · {e.other_account === 'Bank' ? t('Bank') : digits(e.other_account)} · {t('No.')} {digits(e.transaction_id)}</span></> },
    { head: t('Amount'), right: true, cell: (e: Entry) => <span className={`font-semibold ${e.amount > 0 ? 'text-good' : ''}`}>{e.amount > 0 ? '+' : '−'}{money(Math.abs(e.amount))}</span> },
    { head: t('Balance'), right: true, cell: (e: Entry) => money(e.balance_after) },
  ];
};

function OpenAccount({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const { t } = useText();
  const branches = useBranches();
  const papers = useLoad<{ papers: object | null }>('/my/kyc').data;
  const [type, setType] = useState('savings');
  const [branchId, setBranchId] = useState('1');
  const action = useAction();
  return (
    <Dialog title={t('Open a new account')} onClose={onClose}>
      <Form onSubmit={() => action.run(async () => { await api.post('/my/accounts', { type, branchId: Number(branchId) }); onDone(); onClose(); }, t('Request sent. The manager will check it.'))}>
        <Select label={t('Account type')} value={type} onChange={(e) => setType(e.target.value)}><option value="savings">{t('Savings')}</option><option value="current">{t('Current')}</option></Select>
        <Select label={t('Branch')} value={branchId} onChange={(e) => setBranchId(e.target.value)}>{branches.map((b) => <option key={b.id} value={b.id}>{t(b.name)}</option>)}</Select>
        {papers && !papers.papers && <Notice tone="warn">{t('The manager also needs your papers.')} <Link className="font-semibold underline" to="/profile">{t('Send my papers')}</Link></Notice>}
        {action.notice}
        <Button type="submit" busy={action.busy}>{t('Send request')}</Button>
      </Form>
    </Dialog>
  );
}

export function Home() {
  const { t, money, digits, status } = useText();
  const { user } = useMe();
  const go = useNavigate();
  const accounts = useLoad<Account[]>('/my/accounts');
  const main = accounts.data?.find((a) => a.status !== 'closed' && a.status !== 'pending');
  const [opening, setOpening] = useState(false);
  const entries = useLoad<Entry[]>(main ? `/my/accounts/${main.id}/entries` : null);
  const columns = useEntryColumns();
  return (
    <Page title={t('Hello, {name}', { name: user.full_name.split(' ')[0] })} action={<Button kind="soft" icon={Plus} onClick={() => setOpening(true)}>{t('Open an account')}</Button>}>
      {user.digital_locked && <Notice tone="bad">{t('Your account is locked. No money can go out until the bank talks to you.')}</Notice>}
      {!user.has_pin && <Notice tone="warn">{t('Set your transaction PIN before you send money.')} <Link className="font-semibold underline" to="/security">{t('Set PIN')}</Link></Notice>}
      <Loaded from={accounts} empty={t('You have no account yet. Open one to start.')}>{(rows) => (
        <div className="grid gap-5 lg:grid-cols-2">
          <div className="space-y-4">
            {rows.map((a) => (
              <Link key={a.id} to={`/accounts/${a.id}`} className="pop block rounded-2xl bg-main p-6 text-on-main transition hover:-translate-y-0.5">
                <div className="flex items-center justify-between"><span>{status(a.type)} · {t(a.branch)}</span>{a.status !== 'active' && <Status value={a.status} />}</div>
                <div className="mt-2 text-4xl font-semibold tabular-nums">{money(a.balance)}</div>
                <div className="mt-8 tabular-nums tracking-wide">{digits(a.account_number.replace(/(\d{4})(\d{3})(\d{3})/, '$1 $2 $3'))}</div>
              </Link>
            ))}
            <div className="flex flex-wrap gap-2">
              <Button icon={ArrowRightLeft} onClick={() => go('/transfer')}>{t('Send money')}</Button>
              {main && <Button kind="soft" icon={FileDown} onClick={() => openStatement(main.id)}>{t('PDF statement')}</Button>}
              <Button kind="danger" icon={Lock} onClick={() => go('/security')}>{t('Lock my account')}</Button>
            </div>
          </div>
          {main && <Spending accountId={main.id} />}
        </div>
      )}</Loaded>
      {main && (
        <Card>
          <div className="mb-3 flex items-center justify-between"><h2>{t('Latest activity')}</h2><Link className="text-sm font-semibold text-main-text underline underline-offset-4" to={`/accounts/${main.id}`}>{t('See all')}</Link></div>
          <Loaded from={entries} empty={t('Nothing to show yet.')}>{(rows) => <Table rows={rows.slice(0, 5)} columns={columns} />}</Loaded>
        </Card>
      )}
      {opening && <OpenAccount onClose={() => setOpening(false)} onDone={accounts.reload} />}
    </Page>
  );
}

export function AccountPage() {
  const { t, digits } = useText();
  const { id } = useParams();
  const [page, setPage] = useState(1);
  const load = useLoad<Entry[]>(`/my/accounts/${id}/entries?page=${page}`);
  const account = useLoad<Account[]>('/my/accounts').data?.find((a) => a.id === Number(id));
  const columns = useEntryColumns();
  return (
    <Page title={t('Account history')} intro={account && digits(account.account_number)} action={<Button kind="soft" icon={FileDown} onClick={() => openStatement(Number(id))}>{t('PDF statement')}</Button>}>
      <Card>
        <Loaded from={load} empty={t('Nothing to show yet.')}>{(rows) => <Table rows={rows} columns={columns} />}</Loaded>
        <div className="mt-4 flex gap-2">
          <Button kind="soft" disabled={page === 1} onClick={() => setPage(page - 1)}>{t('Newer')}</Button>
          <Button kind="soft" disabled={(load.data?.length ?? 0) < 20} onClick={() => setPage(page + 1)}>{t('Older')}</Button>
        </div>
      </Card>
    </Page>
  );
}
