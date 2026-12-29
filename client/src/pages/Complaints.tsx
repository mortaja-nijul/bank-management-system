import { Plus } from 'lucide-react';
import { useState } from 'react';
import { useMe } from '../App';
import { api, useLoad } from '../api';
import { useText } from '../text';
import { Badge, Button, Card, Dialog, Form, Input, Loaded, Page, Select, Status, TextArea, useAction } from '../ui';

type Row = { id: number; reference: string; category: string; subject: string; status: string; due_at: string; created_at: string; escalated: boolean; customer: string; handled_by: string | null };
type Full = Row & { transaction_id: number | null; messages: { id: number; body: string; author: string; role: string; created_at: string }[] };

/** One screen for three roles: customers see their own, support sees all, the manager sees the late ones. */
export function Complaints() {
  const { t, status, digits, time } = useText();
  const { user } = useMe();
  const isCustomer = user.role === 'customer';
  const list = useLoad<Row[]>('/complaints');
  const [openId, setOpenId] = useState<number | null>(null);
  const [creating, setCreating] = useState(false);
  const selected = openId ?? list.data?.[0]?.id ?? null;
  return (
    <Page title={user.role === 'manager' ? t('Late complaints') : t('Complaints')}
      intro={isCustomer ? t('Every complaint gets a number and a deadline.') : user.role === 'manager' ? t('These passed their deadline, so they came to you automatically.') : t('The nearest deadline comes first.')}
      action={isCustomer && <Button icon={Plus} onClick={() => setCreating(true)}>{t('New complaint')}</Button>}>
      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        <Card>
          <Loaded from={list} empty={t('No complaints here.')}>{(rows) => (
            <ul className="space-y-2">{rows.map((c) => (
              <li key={c.id}>
                <button type="button" aria-pressed={c.id === selected} onClick={() => setOpenId(c.id)} className={`w-full rounded-xl border px-4 py-3 text-left ${c.id === selected ? 'border-main-text bg-tint' : 'border-line hover:bg-tint'}`}>
                  <span className="flex items-start justify-between gap-2"><span className="font-semibold">{c.subject}</span>{c.escalated ? <Badge tone="bad">{t('Late')}</Badge> : <Status value={c.status} />}</span>
                  <span className="block text-sm text-muted">{digits(c.reference)}{!isCustomer && ` · ${c.customer}`}</span>
                  {c.status !== 'resolved' && <span className="block text-sm text-muted">{t('Answer by {time}', { time: time(c.due_at) })}</span>}
                </button>
              </li>
            ))}</ul>
          )}</Loaded>
        </Card>
        {selected && <Thread key={selected} id={selected} isCustomer={isCustomer} onChange={list.reload} />}
      </div>
      {creating && <NewComplaint onClose={() => setCreating(false)} onDone={(id) => { list.reload(); setOpenId(id); }} categories={['unauthorised_transaction', 'transfer_problem', 'cash_deposit', 'loan', 'account', 'other'].map((c) => [c, status(c)])} />}
    </Page>
  );
}

function Thread({ id, isCustomer, onChange }: { id: number; isCustomer: boolean; onChange: () => void }) {
  const { t, status, digits, time } = useText();
  const { user } = useMe();
  const load = useLoad<Full>(`/complaints/${id}`);
  const [text, setText] = useState('');
  const action = useAction();
  const send = (resolve: boolean) => action.run(async () => {
    await (resolve ? api.post(`/complaints/${id}/resolve`, { answer: text }) : api.post(`/complaints/${id}/messages`, { body: text }));
    setText(''); onChange(); if (!(resolve && user.role === 'manager')) load.reload();
  }, resolve ? t('Complaint closed.') : t('Reply sent.'));
  return (
    <Card>
      <Loaded from={load}>{(c) => (
        <div className="space-y-4">
          <div><h2 className="text-lg">{c.subject}</h2><p className="text-sm text-muted">{digits(c.reference)} · {status(c.category)}{c.transaction_id ? ` · ${t('Transaction')} ${digits(c.transaction_id)}` : ''}</p></div>
          <ul className="space-y-3">{c.messages.map((m) => (
            <li key={m.id} className={`max-w-[85%] rounded-2xl px-4 py-3 ${m.role === 'customer' ? 'bg-page' : 'ml-auto bg-tint'}`}>
              <p className="whitespace-pre-wrap break-words">{m.body}</p><p className="mt-1 text-xs text-muted">{m.author} · {status(m.role)} · {time(m.created_at)}</p>
            </li>
          ))}</ul>
          {c.status === 'resolved' ? <Status value="resolved" /> : (
            <Form onSubmit={() => send(false)}>
              <TextArea label={t('Your reply')} value={text} onChange={setText} required maxLength={2000} />
              {action.notice}
              <div className="flex gap-2">
                <Button type="submit" busy={action.busy}>{t('Send reply')}</Button>
                {!isCustomer && <Button kind="soft" busy={action.busy} disabled={text.trim().length < 5} onClick={() => send(true)}>{t('Answer and close')}</Button>}
              </div>
            </Form>
          )}
        </div>
      )}</Loaded>
    </Card>
  );
}

function NewComplaint({ onClose, onDone, categories }: { onClose: () => void; onDone: (id: number) => void; categories: string[][] }) {
  const { t } = useText();
  const [form, setForm] = useState({ category: 'transfer_problem', subject: '', message: '', transactionId: '' });
  const action = useAction();
  return (
    <Dialog title={t('New complaint')} onClose={onClose}>
      <Form onSubmit={() => action.run(async () => {
        const made = await api.post('/complaints', { ...form, transactionId: form.transactionId ? Number(form.transactionId) : undefined });
        onDone(made.id); onClose();
      }, t('Complaint received.'))}>
        <Select label={t('What is it about?')} value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })}>{categories.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</Select>
        <Input label={t('Short title')} value={form.subject} onChange={(e) => setForm({ ...form, subject: e.target.value })} minLength={5} maxLength={120} required />
        <TextArea label={t('What happened?')} value={form.message} onChange={(message) => setForm({ ...form, message })} required minLength={5} maxLength={2000} />
        <Input label={t('Transaction number (optional)')} value={form.transactionId} onChange={(e) => setForm({ ...form, transactionId: e.target.value })} inputMode="numeric" pattern="[0-9]*" hint={t('You can find it in your account history.')} />
        {action.notice}
        <Button type="submit" busy={action.busy}>{t('Send complaint')}</Button>
      </Form>
    </Dialog>
  );
}
