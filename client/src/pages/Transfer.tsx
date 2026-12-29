import { CheckCircle2, Clock, Trash2, UserPlus } from 'lucide-react';
import { useState } from 'react';
import { api, useLoad } from '../api';
import { PinInput } from '../PinInput';
import { useText } from '../text';
import { Button, Card, Dialog, Form, Input, Loaded, Page, Select, Status, Table, useAction } from '../ui';
import type { Account } from './CustomerHome';

type Sent = { id: number; reference: string; amount: number; note: string; status: string; risk_reasons: string[]; decision_note: string | null; created_at: string; to_account: string };
type Saved = { id: number; nickname: string; account_number: string };
const toPaisa = (taka: string) => Math.round(Number(taka) * 100);

export function Transfer() {
  const { t, money, digits, time, message } = useText();
  const accounts = useLoad<Account[]>('/my/accounts');
  const saved = useLoad<Saved[]>('/my/beneficiaries');
  const history = useLoad<Sent[]>('/my/transfers');
  const [form, setForm] = useState({ from: '', to: '', amount: '', note: '' });
  // One key belongs to one payment. If the connection drops, trying again sends the same key.
  const [confirm, setConfirm] = useState<{ name: string; key: string } | null>(null);
  const [pin, setPin] = useState('');
  const [result, setResult] = useState<Sent | null>(null);
  const [nickname, setNickname] = useState<string | null>(null);
  const check = useAction(), pay = useAction(), side = useAction();
  const active = accounts.data?.filter((a) => a.status === 'active') ?? [];
  const fromId = Number(form.from || active[0]?.id);
  const set = (name: keyof typeof form) => (e: { target: { value: string } }) => setForm({ ...form, [name]: e.target.value });

  const review = () => check.run(async () => {
    const found = await api.get(`/my/recipient/${form.to}`);
    setPin(''); setConfirm({ name: found.name, key: crypto.randomUUID() });
  });
  const send = () => pay.run(async () => {
    const sent = await api.post<Sent>('/my/transfers', { fromAccountId: fromId, toAccountNumber: form.to, amount: form.amount, note: form.note, pin }, confirm!.key);
    setConfirm(null); setResult(sent); setForm({ ...form, amount: '', note: '' });
    history.reload(); accounts.reload();
  });

  return (
    <Page title={t('Send money')} intro={t('We show the name before you pay, so you can notice a wrong number.')}>
      <div className="grid gap-5 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <Card>
          <Form onSubmit={review}>
            <Select label={t('From')} value={form.from || String(active[0]?.id ?? '')} onChange={set('from')} required>
              {active.map((a) => <option key={a.id} value={a.id}>{digits(a.account_number)} · {money(a.balance)}</option>)}
            </Select>
            <Input label={t('To account number')} value={form.to} onChange={set('to')} inputMode="numeric" pattern="[0-9]{10}" maxLength={10} required title={t('10 digits')} hint={t('10 digits')} />
            <Input label={t('Amount in taka')} value={form.amount} onChange={set('amount')} inputMode="decimal" pattern="[0-9]{1,9}([.][0-9]{1,2})?" required title="1250.50" />
            <Input label={t('Note (optional)')} value={form.note} onChange={set('note')} maxLength={140} />
            {check.notice}
            <div className="flex flex-wrap gap-2">
              <Button type="submit" busy={check.busy}>{t('Check and continue')}</Button>
              <Button kind="soft" icon={UserPlus} disabled={!/^\d{10}$/.test(form.to)} onClick={() => setNickname('')}>{t('Save recipient')}</Button>
            </div>
          </Form>
        </Card>
        <Card>
          <h2 className="mb-2">{t('Saved recipients')}</h2>
          {side.notice}
          <Loaded from={saved} empty={t('No saved recipients yet.')}>{(rows) => (
            <ul className="space-y-2">{rows.map((b) => (
              <li key={b.id} className="flex items-center gap-1">
                <button type="button" onClick={() => setForm({ ...form, to: b.account_number })} className="flex-1 rounded-xl border border-line px-3 py-2 text-left hover:bg-tint"><span className="block font-semibold">{b.nickname}</span><span className="text-sm text-muted">{digits(b.account_number)}</span></button>
                <button type="button" aria-label={t('Remove {name}', { name: b.nickname })} onClick={() => side.run(async () => { await api.remove(`/my/beneficiaries/${b.id}`); saved.reload(); }, t('Removed.'))} className="rounded-xl p-2.5 text-muted hover:bg-bad-tint hover:text-bad"><Trash2 size={18} aria-hidden /></button>
              </li>
            ))}</ul>
          )}</Loaded>
        </Card>
      </div>

      <Card>
        <h2 className="mb-3">{t('Your transfers')}</h2>
        <Loaded from={history} empty={t('You have not sent any money yet.')}>{(rows) => (
          <Table rows={rows} columns={[
            { head: t('Reference'), cell: (r) => <><span className="font-semibold">{digits(r.reference)}</span><span className="block text-muted">{time(r.created_at)}</span></> },
            { head: t('To'), cell: (r) => <>{digits(r.to_account)}{r.note && <span className="block text-muted">{r.note}</span>}</> },
            { head: t('Status'), cell: (r) => <><Status value={r.status} />{r.status !== 'completed' && <span className="mt-1 block text-muted">{r.decision_note ? message(r.decision_note) : r.risk_reasons.map(message).join(', ')}</span>}</> },
            { head: t('Amount'), right: true, cell: (r) => money(r.amount) },
          ]} />
        )}</Loaded>
      </Card>

      {confirm && (
        <Dialog title={t('Check before you pay')} onClose={() => setConfirm(null)}>
          <Form onSubmit={send}>
            <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2 rounded-xl bg-tint p-4">
              <dt className="text-muted">{t('Name')}</dt><dd className="text-right font-semibold">{confirm.name}</dd>
              <dt className="text-muted">{t('Account')}</dt><dd className="text-right">{digits(form.to)}</dd>
              <dt className="text-muted">{t('Amount')}</dt><dd className="text-right text-xl font-semibold">{money(toPaisa(form.amount))}</dd>
            </dl>
            <PinInput value={pin} onChange={setPin} autoFocus />
            {pay.notice}
            <Button type="submit" busy={pay.busy} className="w-full">{t('Send {amount}', { amount: money(toPaisa(form.amount)) })}</Button>
          </Form>
        </Dialog>
      )}
      {result && (
        <Dialog title={result.status === 'completed' ? t('Money sent') : t('Waiting for a safety check')} onClose={() => setResult(null)}>
          <div className="space-y-3 text-center">
            {result.status === 'completed' ? <CheckCircle2 size={56} className="pop mx-auto text-good" aria-hidden /> : <Clock size={56} className="pop mx-auto text-warn" aria-hidden />}
            <p className="text-2xl font-semibold">{money(result.amount)}</p>
            <p>{result.status === 'completed' ? t('The money has arrived.') : t('No money has left your account. A risk officer will check this transfer first.')}</p>
            <p className="text-sm text-muted">{t('Reference')} {digits(result.reference)}</p>
            <Button onClick={() => setResult(null)}>{t('Close')}</Button>
          </div>
        </Dialog>
      )}
      {nickname !== null && (
        <Dialog title={t('Save recipient')} onClose={() => setNickname(null)}>
          <Form onSubmit={() => side.run(async () => { await api.post('/my/beneficiaries', { nickname, accountNumber: form.to }); saved.reload(); setNickname(null); }, t('Saved.'))}>
            <Input label={t('Short name')} value={nickname} onChange={(e) => setNickname(e.target.value)} maxLength={50} required autoFocus />
            {side.notice}
            <Button type="submit" busy={side.busy}>{t('Save')}</Button>
          </Form>
        </Dialog>
      )}
    </Page>
  );
}
