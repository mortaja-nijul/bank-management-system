import { UserPlus } from 'lucide-react';
import { useState } from 'react';
import { useMe } from '../App';
import { api, useLoad } from '../api';
import { useText } from '../text';
import { useBranches } from './CreditHistory';
import { Badge, Button, Card, Dialog, Form, Input, Loaded, Page, Select, Table, useAction } from '../ui';

export function CustomerSearch() {
  const { t } = useText();
  const [search, setSearch] = useState('');
  const load = useLoad<{ id: number; full_name: string; email: string; digital_locked: boolean }[]>(`/staff/customers?search=${encodeURIComponent(search)}`);
  return (
    <Page title={t('Customers')} intro={t('You can see how to contact a customer, but never their balance.')}>
      <Card>
        <Input className="mb-4 max-w-md" label={t('Search by name or email')} value={search} onChange={(e) => setSearch(e.target.value)} maxLength={100} />
        <Loaded from={load} empty={t('No customer found.')}>{(rows) => <Table rows={rows} columns={[{ head: t('Name'), cell: (r) => <span className="font-semibold">{r.full_name}</span> }, { head: t('Email'), cell: (r) => r.email }, { head: '', right: true, cell: (r) => r.digital_locked && <Badge tone="bad">{t('Locked')}</Badge> }]} />}</Loaded>
      </Card>
    </Page>
  );
}

const staffRoles = ['teller', 'manager', 'loan_officer', 'card_officer', 'support', 'risk_officer', 'auditor', 'admin'];
type Person = { id: number; full_name: string; email: string; role: string; is_active: boolean; is_demo: boolean; branch: string | null };
export function StaffLogins() {
  const { t, status } = useText();
  const { user } = useMe();
  const load = useLoad<Person[]>('/staff/users');
  const empty = { fullName: '', email: '', password: '', role: 'teller', branchId: '' };
  const branches = useBranches();
  const [form, setForm] = useState<typeof empty | null>(null);
  const create = useAction(), change = useAction();
  return (
    <Page title={t('Staff logins')} intro={t('You decide who can log in and what their role is. You never see or move money.')} action={<Button icon={UserPlus} onClick={() => setForm(empty)}>{t('New staff login')}</Button>}>
      {change.notice}
      <Card>
        <Loaded from={load}>{(rows) => <Table rows={rows} columns={[
          { head: t('Name'), cell: (r) => <><span className="font-semibold">{r.full_name}</span><span className="block text-muted">{r.email}</span></> },
          { head: t('Role'), cell: (r) => <>{status(r.role)}{r.role !== 'customer' && <span className="block text-muted">{r.branch ? t(r.branch) : t('All branches')}</span>}</> },
          { head: t('Status'), cell: (r) => <Badge tone={r.is_active ? 'good' : 'bad'}>{r.is_active ? t('Can log in') : t('Turned off')}</Badge> },
          { head: '', right: true, cell: (r) => r.id === user.id ? <span className="text-muted">{t('You')}</span> : r.is_demo ? <span className="text-muted">{t('Demo login')}</span>
            : <Button kind={r.is_active ? 'danger' : 'soft'} busy={change.busy} onClick={() => change.run(async () => { await api.patch(`/staff/users/${r.id}`, { isActive: !r.is_active }); load.reload(); }, t('Done.'))}>{r.is_active ? t('Turn off') : t('Turn on')}</Button> },
        ]} />}</Loaded>
      </Card>
      {form && (
        <Dialog title={t('New staff login')} onClose={() => setForm(null)}>
          <Form onSubmit={() => create.run(async () => { await api.post('/staff/users', { ...form, branchId: form.branchId ? Number(form.branchId) : null }); setForm(null); load.reload(); }, t('Login created.'))}>
            <Input label={t('Full name')} value={form.fullName} onChange={(e) => setForm({ ...form, fullName: e.target.value })} minLength={2} required />
            <Input label={t('Email')} type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} autoComplete="off" required />
            <Input label={t('First password')} type="password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} autoComplete="new-password" minLength={8} required hint={t('At least 8 characters, with letters and numbers.')} />
            <Select label={t('Role')} value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })}>{staffRoles.map((r) => <option key={r} value={r}>{status(r)}</option>)}</Select>
            <Select label={t('Branch')} value={form.branchId} onChange={(e) => setForm({ ...form, branchId: e.target.value })}><option value="">{t('All branches')}</option>{branches.map((b) => <option key={b.id} value={b.id}>{t(b.name)}</option>)}</Select>
            {create.notice}<Button type="submit" busy={create.busy}>{t('Create login')}</Button>
          </Form>
        </Dialog>
      )}
    </Page>
  );
}
