import { CheckCircle2, XCircle } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useMe } from '../App';
import { api, useLoad } from '../api';
import { useText } from '../text';
import { CreditButton } from './CreditHistory';
import { Badge, Button, Card, Form, Input, Loaded, Page, ReasonDialog, Select, Stat, Status, Table, useAction } from '../ui';

export type StaffAccount = { id: number; account_number: string; type: string; status: string; balance: number; created_at: string; full_name: string; email: string; branch: string; papers: string };
export type StaffLoan = { id: number; user_id: number; principal: number; months: number; annual_rate: number; total_payable: number; outstanding: number; purpose: string; status: string; officer_note: string | null; created_at: string; customer: string; average_monthly_income: number };

export function FindAccount() {
  const { t, status, digits, money } = useText();
  const [number, setNumber] = useState('');
  const [found, setFound] = useState<(StaffAccount & { digital_locked: boolean }) | null>(null);
  const action = useAction();
  return (
    <Page title={t('Find account')} intro={t('Each time you look at an account, it is written in the audit log.')}>
      <Card className="max-w-lg">
        <Form onSubmit={() => action.run(async () => { setFound(null); setFound(await api.get(`/staff/accounts/lookup/${number}`)); })}>
          <Input label={t('Account number')} value={number} onChange={(e) => setNumber(e.target.value)} inputMode="numeric" pattern="[0-9]{10}" maxLength={10} required hint={t('Demo accounts: {a} and {b}', { a: digits('1000000001'), b: digits('1000000002') })} />
          {action.notice}<Button type="submit" busy={action.busy}>{t('Find')}</Button>
        </Form>
      </Card>
      {found && <Card className="max-w-lg"><div className="flex justify-between"><h2 className="text-lg">{found.full_name}</h2><span className="flex gap-2">{found.digital_locked && <Badge tone="bad">{t('Locked')}</Badge>}<Status value={found.status} /></span></div><p className="text-muted">{status(found.type)} · {digits(found.account_number)}</p><p className="mt-2 text-3xl font-semibold tabular-nums">{money(found.balance)}</p></Card>}
    </Page>
  );
}

export function AccountList() {
  const { t, status, digits, money } = useText();
  const { user } = useMe();
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState('');
  const load = useLoad<StaffAccount[]>(`/staff/accounts?search=${encodeURIComponent(search)}${filter && `&status=${filter}`}`);
  const [asking, setAsking] = useState<{ account: StaffAccount; to: string } | null>(null);
  const labels: Record<string, string> = { frozen: t('Freeze'), active: t('Unfreeze'), closed: t('Close account') };
  const choices: Record<string, string[]> = { active: ['frozen', 'closed'], frozen: ['active'] };
  return (
    <Page title={t('Accounts')}>
      <Card>
        <div className="mb-4 grid grid-cols-[1fr_14rem] gap-3">
          <Input label={t('Search by name or number')} value={search} onChange={(e) => setSearch(e.target.value)} maxLength={100} />
          <Select label={t('Status')} value={filter} onChange={(e) => setFilter(e.target.value)}><option value="">{t('All')}</option>{['pending', 'active', 'frozen', 'closed'].map((s) => <option key={s} value={s}>{status(s)}</option>)}</Select>
        </div>
        <Loaded from={load} empty={t('No account found.')}>{(rows) => <Table rows={rows} columns={[
          { head: t('Customer'), cell: (r) => <><span className="font-semibold">{r.full_name}</span><span className="block text-muted">{r.email}</span></> },
          { head: t('Account'), cell: (r) => <>{digits(r.account_number)}<span className="block text-muted">{status(r.type)} · {t(r.branch)}</span></> },
          { head: t('Status'), cell: (r) => <Status value={r.status} /> },
          { head: t('Balance'), right: true, cell: (r) => money(r.balance) },
          ...(user.role === 'manager' ? [{ head: '', right: true, cell: (r: StaffAccount) => <span className="flex justify-end gap-2">{(choices[r.status] ?? []).map((to) => <Button key={to} kind="soft" onClick={() => setAsking({ account: r, to })}>{labels[to]}</Button>)}</span> }] : []),
        ]} />}</Loaded>
      </Card>
      {asking && <ReasonDialog title={labels[asking.to]} detail={`${asking.account.full_name} · ${digits(asking.account.account_number)}`} confirm={labels[asking.to]} danger={asking.to !== 'active'} onClose={() => setAsking(null)}
        onConfirm={async (reason) => { await api.post(`/staff/accounts/${asking.account.id}/status`, { status: asking.to, reason }); load.reload(); }} />}
    </Page>
  );
}

type Summary = { accounts: { status: string; count: number; balance: number }[]; daily: { day: string; kind: string; count: number; amount: number }[]; loans: { status: string; count: number; outstanding: number }[]; waiting: Record<string, number>; branches: { id: number; name: string; count: number; balance: number }[]; savings: { kind: string; count: number; balance: number }[] };
export function Overview() {
  const { t, status, count, money, date } = useText();
  const { user } = useMe();
  const load = useLoad<Summary>('/staff/reports/summary');
  const tiles: [string, string, string][] = [['accounts', t('New accounts'), '/approvals'], ['papers', t('Customer papers'), '/approvals'], ['cash', t('Large cash'), '/approvals'], ['loans', t('Loans to approve'), '/approvals'], ['cards', t('Large card limits'), '/approvals'], ['late_complaints', t('Late complaints'), '/complaints'], ['drawer_differences', t('Drawer differences'), '/drawers'], ['transfers', t('Safety checks (risk officer)'), '']];
  return (
    <Page title={user.role === 'manager' ? t('Hello, {name}', { name: user.full_name.split(' ')[0] }) : t('Reports')} intro={t('What is waiting in the bank right now.')}>
      <Loaded from={load}>{(s) => (
        <>
          <div className="grid grid-cols-2 gap-4 xl:grid-cols-3">{tiles.map(([key, label, to]) => {
            const stat = <Stat value={count(s.waiting[key])} label={label} tone={s.waiting[key] && /late|differ/.test(key) ? 'bad' : undefined} />;
            return to && user.role === 'manager' ? <Link key={key} to={to} className="rounded-2xl transition hover:-translate-y-0.5">{stat}</Link> : <div key={key}>{stat}</div>;
          })}</div>
          <div className="grid items-start gap-5 lg:grid-cols-2">
            <Card>
              <h2 className="mb-3">{t('Accounts and deposits')}</h2>
              <Table rows={s.accounts.map((a) => ({ ...a, id: a.status }))} columns={[{ head: t('Status'), cell: (r) => <Status value={r.status} /> }, { head: t('Accounts'), right: true, cell: (r) => count(r.count) }, { head: t('Balance'), right: true, cell: (r) => money(r.balance) }]} />
            </Card>
            <Card>
              <h2 className="mb-3">{t('Loans')}</h2>
              <Table rows={s.loans.map((a) => ({ ...a, id: a.status }))} columns={[{ head: t('Status'), cell: (r) => <Status value={r.status} /> }, { head: t('Loans'), right: true, cell: (r) => count(r.count) }, { head: t('Left to pay'), right: true, cell: (r) => money(r.outstanding) }]} />
            </Card>
          </div>
          <div className="grid items-start gap-5 lg:grid-cols-2">
            <Card>
              <h2 className="mb-3">{t('Branches')}</h2>
              <Table rows={s.branches} columns={[{ head: t('Branch'), cell: (r) => t(r.name) }, { head: t('Accounts'), right: true, cell: (r) => count(r.count) }, { head: t('Balance'), right: true, cell: (r) => money(r.balance) }]} />
            </Card>
            <Card>
              <h2 className="mb-3">{t('Savings plans')}</h2>
              <Table rows={s.savings.map((a) => ({ ...a, id: a.kind }))} columns={[{ head: t('Type'), cell: (r) => (r.kind === 'dps' ? t('Monthly savings (DPS)') : t('Fixed deposit (FDR)')) }, { head: t('How many'), right: true, cell: (r) => count(r.count) }, { head: t('Balance'), right: true, cell: (r) => money(r.balance) }]} />
            </Card>
          </div>
          <Card>
            <h2 className="mb-3">{t('Money moved in the last 14 days')}</h2>
            <Table rows={[...s.daily].reverse().map((d) => ({ ...d, id: d.day + d.kind }))} columns={[{ head: t('Date'), cell: (r) => date(r.day) }, { head: t('Type'), cell: (r) => status(r.kind) }, { head: t('How many'), right: true, cell: (r) => count(r.count) }, { head: t('Amount'), right: true, cell: (r) => money(r.amount) }]} />
          </Card>
        </>
      )}</Loaded>
    </Page>
  );
}

export function StaffLoans() {
  const { t, money, digits, date } = useText();
  const { user } = useMe();
  const load = useLoad<StaffLoan[]>('/staff/loans');
  const [asking, setAsking] = useState<{ loan: StaffLoan; approve: boolean } | null>(null);
  const officer = user.role === 'loan_officer';
  return (
    <Page title={officer ? t('Loan applications') : t('Loans')} intro={officer ? t('You check the application. The manager makes the final decision and pays it out.') : undefined}>
      <Loaded from={load} empty={t('No loan applications.')}>{(rows) => (
        <div className="space-y-4">{rows.map((l) => (
          <Card key={l.id}>
            <div className="flex items-start justify-between gap-4"><div><h2 className="text-lg">{l.customer}</h2><p className="text-muted">{l.purpose} · {date(l.created_at)}</p></div><Status value={l.status} /></div>
            <dl className="mt-4 grid grid-cols-2 gap-4 lg:grid-cols-4">{[
              [t('Loan amount'), money(l.principal)], [t('How long'), t('{n} months', { n: digits(l.months) })], [t('Each month'), money(Math.round(l.total_payable / l.months))], [t('Average money in, each month'), money(l.average_monthly_income)],
            ].map(([k, v]) => <div key={k}><dt className="text-sm text-muted">{k}</dt><dd className="font-semibold tabular-nums">{v}</dd></div>)}</dl>
            {l.officer_note && <p className="mt-3 rounded-xl bg-tint px-4 py-3 text-sm">{t('Officer’s note')}: {l.officer_note}</p>}
            {officer && <div className="mt-4 flex flex-wrap gap-2">{l.status === 'submitted' && <><Button onClick={() => setAsking({ loan: l, approve: true })}>{t('Send to manager')}</Button><Button kind="danger" onClick={() => setAsking({ loan: l, approve: false })}>{t('Decline')}</Button></>}<CreditButton userId={l.user_id} name={l.customer} /></div>}
          </Card>
        ))}</div>
      )}</Loaded>
      {asking && <ReasonDialog title={asking.approve ? t('Send to manager') : t('Decline this loan')} detail={`${asking.loan.customer} · ${money(asking.loan.principal)}`} confirm={asking.approve ? t('Send to manager') : t('Decline')} danger={!asking.approve} onClose={() => setAsking(null)}
        onConfirm={async (note) => { await api.post(`/staff/loans/${asking.loan.id}/review`, { approve: asking.approve, note }); load.reload(); }} />}
    </Page>
  );
}

export function LedgerCheck() {
  const { t, money, digits } = useText();
  const load = useLoad<{ ok: boolean; total: number; wrongBalances: { account_number: string; balance: number; ledger_balance: number }[]; wrongTransactions: { id: number }[] }>('/staff/ledger/check');
  return (
    <Page title={t('Ledger check')} intro={t('Every transaction has a minus and a plus. If nothing is lost, they add up to zero.')} action={<Button kind="soft" onClick={load.reload}>{t('Check again')}</Button>}>
      <Loaded from={load}>{(r) => (
        <>
          <Card className="flex items-center gap-6">
            {r.ok ? <CheckCircle2 size={72} className="shrink-0 text-good" aria-hidden /> : <XCircle size={72} className="shrink-0 text-bad" aria-hidden />}
            <div><p className="text-2xl font-semibold">{r.ok ? t('The books are correct') : t('The books have a problem')}</p><p className="text-muted">{t('All entries together: {amount}', { amount: money(r.total) })}</p></div>
          </Card>
          <div className="grid grid-cols-2 gap-4">
            <Stat value={digits(r.wrongBalances.length)} label={t('Accounts with a wrong balance')} tone={r.wrongBalances.length ? 'bad' : undefined} />
            <Stat value={digits(r.wrongTransactions.length)} label={t('Transactions that do not match')} tone={r.wrongTransactions.length ? 'bad' : undefined} />
          </div>
        </>
      )}</Loaded>
    </Page>
  );
}

type Log = { id: number; action: string; target: string; details: Record<string, unknown>; created_at: string; actor: string | null; role: string | null };
export function AuditLog() {
  const { t, status, time } = useText();
  const [filter, setFilter] = useState('');
  const [page, setPage] = useState(1);
  const load = useLoad<Log[]>(`/staff/audit?action=${filter}&page=${page}`);
  return (
    <Page title={t('Audit log')} intro={t('Who did what, and when. Nobody can edit or delete it, not even the admin.')}>
      <Card>
        <Select className="mb-4 max-w-xs" label={t('Show')} value={filter} onChange={(e) => { setFilter(e.target.value); setPage(1); }}>
          <option value="">{t('Everything')}</option><option value="access.denied">{t('Blocked attempts')}</option><option value="login">{t('Logins')}</option><option value="transfer">{t('Transfers')}</option><option value="cash">{t('Cash')}</option><option value="account">{t('Accounts')}</option><option value="user">{t('Users')}</option>
        </Select>
        <Loaded from={load} empty={t('Nothing to show yet.')}>{(rows) => <Table rows={rows} columns={[
          { head: t('Time'), cell: (r) => <span className="whitespace-nowrap">{time(r.created_at)}</span> },
          { head: t('Who'), cell: (r) => <>{r.actor}<span className="block text-muted">{r.role && status(r.role)}</span></> },
          { head: t('Action'), cell: (r) => <Badge tone={/denied|mismatch|locked|rejected|held/.test(r.action) ? 'bad' : 'plain'}>{r.action}</Badge> },
          { head: t('Record'), cell: (r) => <><span className="break-all">{r.target}</span><span className="block break-all text-xs text-muted">{Object.entries(r.details).map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : v}`).join(', ')}</span></> },
        ]} />}</Loaded>
        <div className="mt-4 flex gap-2"><Button kind="soft" disabled={page === 1} onClick={() => setPage(page - 1)}>{t('Newer')}</Button><Button kind="soft" disabled={(load.data?.length ?? 0) < 50} onClick={() => setPage(page + 1)}>{t('Older')}</Button></div>
      </Card>
    </Page>
  );
}
