import { useState } from 'react';
import { api, useLoad } from '../api';
import { useText } from '../text';
import { Button, Card, Dialog, Form, Input, Loaded, Notice, Page, Select, Status, Table, useAction } from '../ui';
import { PinDialog } from './Cards';
import type { Account } from './CustomerHome';

type Cheque = { number: number; status: string; told_amount: number | null; told_payee: string | null; amount: number | null; returned: number; account_number: string };
type Book = { id: number; leaves: number; status: string; created_at: string; account_number: string };
const cash = { inputMode: 'decimal' as const, pattern: '[0-9]{1,9}([.][0-9]{1,2})?', required: true };

export function Cheques() {
  const { t, digits, money, date } = useText();
  const load = useLoad<{ books: Book[]; cheques: Cheque[] }>('/my/cheques');
  const accounts = useLoad<Account[]>('/my/accounts').data?.filter((a) => a.status === 'active') ?? [];
  const [asking, setAsking] = useState<'book' | { cheque: Cheque; what: 'tell' | 'stop' } | null>(null);
  const [book, setBook] = useState({ accountId: '', leaves: '10' });
  const [tell, setTell] = useState({ amount: '', payee: '' });
  const stop = useAction();
  return (
    <Page title={t('Cheques')} intro={t('Tell the bank about a cheque before you give it. Then nobody can change the amount or the name.')} action={accounts.length > 0 && <Button onClick={() => setAsking('book')}>{t('Ask for a cheque book')}</Button>}>
      <Loaded from={load}>{({ books, cheques }) => (
        <>
          {books.filter((b) => b.status !== 'issued').map((b) => <Card key={b.id}><div className="flex items-center justify-between gap-4"><p>{t('Cheque book with {n} leaves', { n: digits(b.leaves) })} · {date(b.created_at)}</p><Status value={b.status} /></div></Card>)}
          <Card>
            <h2 className="mb-3">{t('Your cheques')}</h2>
            {cheques.length ? <Table rows={cheques.map((c) => ({ ...c, id: c.number }))} columns={[
              { head: t('Cheque'), cell: (c) => <><span className="font-semibold tabular-nums">{digits(c.number)}</span><span className="block text-muted">{digits(c.account_number)}</span></> },
              { head: t('Status'), cell: (c) => <><Status value={c.status} />{c.returned > 0 && <span className="block text-sm text-bad">{t('Came back {n} times', { n: digits(c.returned) })}</span>}</> },
              { head: t('What you told the bank'), cell: (c) => c.told_amount ? <>{money(c.told_amount)}<span className="block text-muted">{c.told_payee}</span></> : <span className="text-muted">{t('Nothing yet')}</span> },
              { head: '', right: true, cell: (c) => c.status === 'unused' ? <span className="flex flex-wrap justify-end gap-2"><Button kind="soft" onClick={() => { setTell({ amount: c.told_amount ? String(c.told_amount / 100) : '', payee: c.told_payee ?? '' }); setAsking({ cheque: c, what: 'tell' }); }}>{t('Tell the bank')}</Button><Button kind="danger" onClick={() => setAsking({ cheque: c, what: 'stop' })}>{t('Stop')}</Button></span> : c.amount ? money(c.amount) : '' },
            ]} /> : <p className="text-muted">{t('You have no cheques yet. Ask for a cheque book to start.')}</p>}
          </Card>
        </>
      )}</Loaded>
      {asking === 'book' && (
        <PinDialog title={t('Ask for a cheque book')} confirm={t('Send request')} done={t('Request sent. The teller will prepare it.')} onClose={() => setAsking(null)}
          onConfirm={(pin) => api.post('/my/cheque-books', { accountId: Number(book.accountId || accounts[0].id), leaves: Number(book.leaves), pin }).then(load.reload)}>
          <Select label={t('Account')} value={book.accountId || String(accounts[0]?.id ?? '')} onChange={(e) => setBook({ ...book, accountId: e.target.value })}>{accounts.map((a) => <option key={a.id} value={a.id}>{digits(a.account_number)}</option>)}</Select>
          <Select label={t('How many leaves')} value={book.leaves} onChange={(e) => setBook({ ...book, leaves: e.target.value })}><option value="10">{digits(10)}</option><option value="25">{digits(25)}</option></Select>
        </PinDialog>
      )}
      {asking && asking !== 'book' && asking.what === 'tell' && (
        <PinDialog title={t('Cheque {n}', { n: digits(asking.cheque.number) })} confirm={t('Tell the bank')} done={t('Saved. The bank pays only this amount to this person.')} onClose={() => setAsking(null)}
          onConfirm={(pin) => api.post(`/my/cheques/${asking.cheque.number}/tell`, { ...tell, pin }).then(load.reload)}>
          <Input label={t('Amount in taka')} value={tell.amount} onChange={(e) => setTell({ ...tell, amount: e.target.value })} {...cash} />
          <Input label={t('Name on the cheque')} value={tell.payee} onChange={(e) => setTell({ ...tell, payee: e.target.value })} minLength={2} maxLength={100} required />
        </PinDialog>
      )}
      {asking && asking !== 'book' && asking.what === 'stop' && (
        <Dialog title={t('Stop cheque {n}?', { n: digits(asking.cheque.number) })} onClose={() => setAsking(null)}>
          <div className="space-y-4"><p>{t('Nobody can use it after this. You cannot undo it.')}</p>{stop.notice}
            <Button kind="danger" busy={stop.busy} onClick={() => stop.run(async () => { await api.post(`/my/cheques/${asking.cheque.number}/stop`); setAsking(null); load.reload(); }, t('Cheque stopped.'))}>{t('Yes, stop it')}</Button></div>
        </Dialog>
      )}
    </Page>
  );
}

type Waiting = Book & { customer: string };
export function ChequeDesk() {
  const { t, digits, money, date } = useText();
  const books = useLoad<Waiting[]>('/staff/cheque-books');
  const [form, setForm] = useState({ number: '', amount: '', toAccountNumber: '' });
  const [payee, setPayee] = useState('');
  const pay = useAction(), decide = useAction();
  const set = (name: keyof typeof form) => (e: { target: { value: string } }) => { setPayee(''); setForm({ ...form, [name]: e.target.value }); };
  return (
    <Page title={t('Cheques')} intro={t('The money goes to the account of the person named on the cheque.')}>
      <div className="grid items-start gap-5 lg:grid-cols-2">
        <Card>
          <h2 className="mb-3">{t('Pay a cheque')}</h2>
          <Form onSubmit={() => (payee
            ? pay.run(async () => { await api.post('/staff/cheques/pay', form); setPayee(''); setForm({ number: '', amount: '', toAccountNumber: '' }); }, t('Paid. Both customers have an alert.'))
            : pay.run(async () => setPayee((await api.get<{ full_name: string }>(`/staff/accounts/lookup/${form.toAccountNumber}`)).full_name)))}>
            <Input label={t('Cheque number')} value={form.number} onChange={set('number')} inputMode="numeric" pattern="[0-9]{7,10}" maxLength={10} required hint={t('Demo cheque: {n}', { n: digits(1000001) })} />
            <Input label={t('Amount in taka')} value={form.amount} onChange={set('amount')} {...cash} hint={t('From {amount}, the customer must tell the bank first.', { amount: money(50_000_00) })} />
            <Input label={t('Account of the person on the cheque')} value={form.toAccountNumber} onChange={set('toAccountNumber')} inputMode="numeric" pattern="[0-9]{10}" maxLength={10} required hint={t('Demo account: {n}', { n: digits('1000000002') })} />
            {payee && <Notice tone="warn">{t('Is the name on the cheque {name}? If not, do not pay.', { name: payee })}</Notice>}
            {pay.notice}<Button type="submit" busy={pay.busy}>{payee ? t('Yes, pay it') : t('Check the name')}</Button>
          </Form>
        </Card>
        <Card>
          <h2 className="mb-3">{t('Cheque book requests')}</h2>{decide.notice}
          <Loaded from={books} empty={t('Nothing is waiting.')}>{(rows) => <Table rows={rows} columns={[
            { head: t('Customer'), cell: (r) => <><span className="font-semibold">{r.customer}</span><span className="block text-muted">{digits(r.account_number)}</span></> },
            { head: t('Leaves'), cell: (r) => <>{digits(r.leaves)}<span className="block text-muted">{date(r.created_at)}</span></> },
            { head: '', right: true, cell: (r) => <span className="flex flex-wrap justify-end gap-2">{[true, false].map((approve) => <Button key={String(approve)} kind={approve ? 'main' : 'soft'} busy={decide.busy} onClick={() => decide.run(async () => { await api.post(`/staff/cheque-books/${r.id}/decision`, { approve }); books.reload(); }, t('Done.'))}>{approve ? t('Give the book') : t('Decline')}</Button>)}</span> },
          ]} />}</Loaded>
        </Card>
      </div>
    </Page>
  );
}
