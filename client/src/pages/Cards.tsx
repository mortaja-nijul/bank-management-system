import { Banknote, Check, CreditCard, Gift, Lock, LockOpen, ShoppingBag, TriangleAlert, X } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { useMe } from '../App';
import { api, useLoad } from '../api';
import { Mark } from '../Mark';
import { PinInput } from '../PinInput';
import { useText } from '../text';
import { Badge, Button, Card, Dialog, Form, Input, Loaded, Notice, Page, ReasonDialog, Select, Status, Table, useAction } from '../ui';
import type { Account } from './CustomerHome';
import { DebitCards } from './DebitCards';

type Product = { name: string; minIncome: number; maxLimit: number; annualRate: number };
type MyCard = { id: number; product: string; last4: string; status: string; credit_limit: number; annual_rate: number; balance: number; interest_bearing: number; cash_owed: number; points: number; autopay: string; next_bill_day: string };
type Bill = { id: number; card_id: number; bill_day: string; due_day: string; opening: number; spent: number; paid_before: number; charges: number; total_due: number; minimum_due: number; paid: number; status: string };
type Entry = { id: number; card_id: number; kind: string; amount: number; description: string; day: string; bill_id: number | null; dispute: string | null; answer: string | null; instalments: number | null };
type Application = { id: number; product: string; requested_limit: number; status: string; officer_note: string | null };
type Data = { cards: MyCard[]; bills: Bill[]; entries: Entry[]; applications: Application[]; plans: { id: number; card_id: number; monthly: number; not_billed: number }[]; products: Record<string, Product>; shops: string[]; today: string; demo: boolean };
const takaPattern = { inputMode: 'decimal' as const, pattern: '[0-9]{1,9}([.][0-9]{1,2})?', required: true };
const asText = (paisa: number) => (paisa / 100).toFixed(2);

/** Asks for the PIN before anything that moves money or changes the card. */
export function PinDialog({ title, children, confirm, done, onConfirm, onClose }: { title: string; children?: ReactNode; confirm: string; done: string; onConfirm: (pin: string) => Promise<unknown>; onClose: () => void }) {
  const [pin, setPin] = useState('');
  const action = useAction();
  return (
    <Dialog title={title} onClose={onClose}>
      <Form onSubmit={() => action.run(async () => { await onConfirm(pin); onClose(); }, done)}>
        {children}<PinInput value={pin} onChange={setPin} />{action.notice}
        <Button type="submit" busy={action.busy}>{confirm}</Button>
      </Form>
    </Dialog>
  );
}

export function Plastic({ name, holder, last4, active, label, amount, dark }: { name: string; holder?: string; last4: string; active: boolean; label: string; amount: number; dark?: boolean }) {
  const { t, money, digits } = useText();
  const { user } = useMe();
  return (
    <div className={`pop flex aspect-[1.7] w-full max-w-sm flex-col justify-between rounded-2xl p-5 text-white ${!active ? 'bg-[#55647f]' : dark ? 'bg-[#14233f]' : 'bg-[#1d4fa8]'}`}>
      <div className="flex items-start justify-between"><span><span className="block font-semibold">{name}</span><span className="text-sm">{t('Bank of North Bengal')}</span></span><Mark size={44} on="white" /></div>
      <div className="text-xl tracking-widest">•••• •••• •••• {digits(last4)}</div>
      <div className="flex items-end justify-between"><span className="text-sm">{holder ?? user.full_name}</span><span className="text-right text-sm">{label}<span className="block text-base font-semibold tabular-nums">{money(amount)}</span></span></div>
    </div>
  );
}

export function Cards() {
  const { t } = useText();
  const load = useLoad<Data>('/my/cards');
  const [applying, setApplying] = useState(false);
  return (
    <Page title={t('Cards')}>
      <DebitCards />
      <div className="border-t border-line pt-5"><h2 className="text-xl">{t('Credit cards')}</h2><p className="text-muted">{t('Pay the whole bill by the due day and it costs you nothing extra.')}</p></div>
      <Loaded from={load}>{(d) => (
        <>
          {d.applications.filter((a) => a.status !== 'approved').slice(0, 1).map((a) => <Waiting key={a.id} application={a} product={d.products[a.product]} />)}
          {d.cards.map((c) => <OneCard key={c.id} card={c} data={d} reload={load.reload} />)}
          {d.applications.some((a) => ['submitted', 'recommended'].includes(a.status)) ? null : !d.cards.length || applying ? <Apply products={d.products} onDone={() => { setApplying(false); load.reload(); }} /> : <Button kind="soft" icon={CreditCard} onClick={() => setApplying(true)}>{t('Get another card')}</Button>}
        </>
      )}</Loaded>
    </Page>
  );
}

function Waiting({ application, product }: { application: Application; product: Product }) {
  const { t, money } = useText();
  return (
    <Card><div className="flex items-start justify-between gap-4"><div><h2>{t('Your application')}: {product.name}</h2><p className="text-muted">{t('Limit you asked for')}: {money(application.requested_limit)}</p>{application.officer_note && <p className="mt-2 text-sm">{t('Officer’s note')}: {application.officer_note}</p>}</div><Status value={application.status} /></div></Card>
  );
}

function OneCard({ card, data, reload }: { card: MyCard; data: Data; reload: () => void }) {
  const { t, status, money, digits, date, count } = useText();
  const bill = data.bills.find((b) => b.card_id === card.id);
  const later = data.plans.filter((p) => p.card_id === card.id).reduce((sum, p) => sum + p.not_billed, 0);
  const [asking, setAsking] = useState<null | 'activate' | 'unlock' | 'close' | 'cash' | 'pay' | 'lost' | 'autopay'>(null);
  const [amount, setAmount] = useState('');
  const [autopay, setAutopay] = useState(card.autopay);
  const [key, setKey] = useState('');
  const [report, setReport] = useState<Entry | null>(null);
  const [split, setSplit] = useState<Entry | null>(null);
  const quick = useAction();
  const open = (what: typeof asking, value = '') => { setAmount(value); setKey(crypto.randomUUID()); setAsking(what); };
  const change = (action: string) => (pin: string) => api.post(`/my/cards/${card.id}/status`, { action, pin }).then(reload);
  const free = card.credit_limit - card.balance;
  const left = bill ? Math.max(0, bill.total_due - bill.paid) : 0;
  const entries = data.entries.filter((e) => e.card_id === card.id);

  return (
    <div className="space-y-5">
      <div className="grid gap-5 lg:grid-cols-[auto_1fr]">
        <div className="space-y-3 lg:w-96">
          <Plastic name={data.products[card.product].name} last4={card.last4} active={card.status === 'active'} label={t('Limit')} amount={card.credit_limit} />
          {card.status === 'inactive' && <Notice tone="warn">{t('This card is new. Activate it to start.')}</Notice>}
          {quick.notice}
          <div className="flex flex-wrap gap-2">
            {card.status === 'inactive' && <Button icon={Check} onClick={() => open('activate')}>{t('Activate')}</Button>}
            {card.status === 'active' && <Button kind="soft" icon={Lock} busy={quick.busy} onClick={() => quick.run(async () => { await api.post(`/my/cards/${card.id}/status`, { action: 'lock' }); reload(); }, t('Card locked.'))}>{t('Lock card')}</Button>}
            {card.status === 'locked' && <Button icon={LockOpen} onClick={() => open('unlock')}>{t('Unlock card')}</Button>}
            <Button kind="danger" icon={TriangleAlert} onClick={() => open('lost')}>{t('Lost or stolen')}</Button>
          </div>
        </div>

        <Card>
          <div className="mb-3 flex items-center justify-between"><h2>{t('This month’s bill')}</h2>{bill && <Status value={bill.status} />}</div>
          {bill && left > 0 ? (
            <>
              <div className="flex flex-wrap items-end gap-x-10 gap-y-3">
                <div><div className="text-sm text-muted">{t('Left to pay')}</div><div className="text-3xl font-semibold tabular-nums">{money(left)}</div></div>
                <div><div className="text-sm text-muted">{t('Minimum')}</div><div className="text-xl tabular-nums">{money(Math.max(0, bill.minimum_due - bill.paid))}</div></div>
                <div><div className="text-sm text-muted">{t('Pay by')}</div><div className="text-xl">{date(bill.due_day)}</div></div>
              </div>
              <div className="my-4 flex flex-wrap gap-2">
                <Button onClick={() => open('pay', asText(left))}>{t('Pay all')}</Button>
                {bill.paid < bill.minimum_due && <Button kind="soft" onClick={() => open('pay', asText(bill.minimum_due - bill.paid))}>{t('Pay the minimum')}</Button>}
                <Button kind="soft" onClick={() => open('pay')}>{t('Other amount')}</Button>
              </div>
              <p className="text-sm text-muted">{t('If you pay only the minimum, the unpaid part costs {rate}% interest a year after the due day.', { rate: digits(card.annual_rate) })}</p>
            </>
          ) : (
            <div className="space-y-3"><p>{t('Nothing to pay now. The next bill comes on {day}.', { day: date(card.next_bill_day) })}</p>{card.balance > 0 && <Button kind="soft" onClick={() => open('pay', asText(card.balance))}>{t('Pay early')}</Button>}</div>
          )}
          <dl className="mt-4 grid grid-cols-2 gap-4 border-t border-line pt-4 lg:grid-cols-4">{[
            [t('You can use'), money(free)], [t('Owed in total'), money(card.balance)], [t('In instalments, not billed yet'), money(later)], [t('Points'), count(card.points)],
          ].map(([k, v]) => <div key={k}><dt className="text-sm text-muted">{k}</dt><dd className="font-semibold tabular-nums">{v}</dd></div>)}</dl>
          <div className="mt-4 flex flex-wrap items-end gap-2">
            <Select className="w-full sm:w-64" label={t('Automatic payment')} value={autopay} onChange={(e) => setAutopay(e.target.value)}><option value="off">{t('Off')}</option><option value="minimum">{t('Pay the minimum')}</option><option value="full">{t('Pay all')}</option></Select>
            {autopay !== card.autopay && <Button onClick={() => open('autopay')}>{t('Save')}</Button>}
          </div>
        </Card>
      </div>

      {card.status === 'active' && <UseCard card={card} data={data} reload={reload} onCash={() => open('cash')} />}

      <Card>
        <h2 className="mb-3">{t('Card activity')}</h2>
        {entries.length ? <Table rows={entries} columns={[
          { head: t('Date'), cell: (e) => <span className="whitespace-nowrap">{date(e.day)}</span> },
          { head: t('Details'), cell: (e) => <><span className="font-semibold">{e.kind === 'purchase' ? e.description : status(e.kind)}</span><span className="block text-muted">{e.bill_id ? t('On a bill') : t('Not billed yet')}{e.instalments ? ` · ${t('{n} instalments', { n: digits(e.instalments) })}` : ''}</span></> },
          { head: t('Amount'), right: true, cell: (e) => <span className={`font-semibold ${e.amount < 0 ? 'text-good' : ''}`}>{money(e.amount)}</span> },
          { head: '', right: true, cell: (e) => e.kind !== 'purchase' ? null : e.dispute ? <span className="inline-block max-w-56 whitespace-normal text-right"><Badge tone={e.dispute === 'accepted' ? 'good' : e.dispute === 'open' ? 'warn' : 'bad'}>{e.dispute === 'accepted' ? t('Money returned') : e.dispute === 'open' ? t('Being checked') : t('Charge stays')}</Badge>{e.answer && <span className="mt-1 block text-muted">{e.answer}</span>}</span>
            : <span className="flex justify-end gap-2">{!e.bill_id && !e.instalments && e.amount >= 300_000 && card.status === 'active' && <Button kind="soft" onClick={() => setSplit(e)}>{t('Pay in parts')}</Button>}<Button kind="soft" onClick={() => setReport(e)}>{t('Not mine')}</Button></span> },
        ]} /> : <p className="text-muted">{t('Nothing to show yet.')}</p>}
      </Card>

      {data.bills.some((b) => b.card_id === card.id) && (
        <Card>
          <h2 className="mb-3">{t('All bills')}</h2>
          <Table rows={data.bills.filter((b) => b.card_id === card.id)} columns={[
            { head: t('Bill day'), cell: (b) => date(b.bill_day) }, { head: t('Pay by'), cell: (b) => date(b.due_day) },
            { head: t('From before'), right: true, cell: (b) => money(b.opening) }, { head: t('Paid or returned'), right: true, cell: (b) => money(-b.paid_before) }, { head: t('Spent'), right: true, cell: (b) => money(b.spent) }, { head: t('Interest and fees'), right: true, cell: (b) => money(b.charges) },
            { head: t('Bill'), right: true, cell: (b) => <span className="font-semibold">{money(b.total_due)}</span> }, { head: t('Status'), right: true, cell: (b) => <Status value={b.status} /> },
          ]} />
        </Card>
      )}
      {card.balance === 0 && card.status !== 'inactive' && <button type="button" className="text-sm text-muted underline underline-offset-4" onClick={() => open('close')}>{t('Close this card')}</button>}

      {asking === 'activate' && <PinDialog title={t('Activate your card')} confirm={t('I agree, activate it')} done={t('Your card is active.')} onClose={() => setAsking(null)} onConfirm={change('activate')}>
        <p>{t('Interest on unpaid bills is {rate}% a year. A late payment costs {fee}. Cash costs interest from the first day.', { rate: digits(card.annual_rate), fee: money(500_00) })}</p></PinDialog>}
      {asking === 'unlock' && <PinDialog title={t('Unlock card')} confirm={t('Unlock card')} done={t('Your card is active.')} onClose={() => setAsking(null)} onConfirm={change('unlock')} />}
      {asking === 'close' && <PinDialog title={t('Close this card')} confirm={t('Close this card')} done={t('Card closed.')} onClose={() => setAsking(null)} onConfirm={change('close')} />}
      {asking === 'autopay' && <PinDialog title={t('Automatic payment')} confirm={t('Save')} done={t('Saved.')} onClose={() => setAsking(null)} onConfirm={(pin) => api.post(`/my/cards/${card.id}/autopay`, { autopay, pin }).then(reload)}><p>{t('The bank pays the bill from your account on the due day.')}</p></PinDialog>}
      {(asking === 'pay' || asking === 'cash') && <PinDialog title={asking === 'pay' ? t('Pay the card') : t('Cash advance')} confirm={asking === 'pay' ? t('Pay') : t('Take the cash')} done={asking === 'pay' ? t('Payment received.') : t('The money is in your account.')} onClose={() => setAsking(null)}
        onConfirm={(pin) => api.post(`/my/cards/${card.id}/${asking === 'pay' ? 'payments' : 'cash'}`, { amount, pin }, key).then(reload)}>
        {asking === 'cash' && <Notice tone="warn">{t('Cash has no free days. Interest counts from today.')}</Notice>}
        <Input label={t('Amount in taka')} value={amount} onChange={(e) => { setAmount(e.target.value); setKey(crypto.randomUUID()); }} {...takaPattern} /></PinDialog>}
      {asking === 'lost' && (
        <Dialog title={t('Block this card for good?')} onClose={() => setAsking(null)}>
          <div className="space-y-4"><p>{t('The old number stops working now. You get a new card with a new number. The bank covers anything charged to the old card from now on.')}</p>{quick.notice}
            <Button kind="danger" busy={quick.busy} onClick={() => quick.run(async () => { await api.post(`/my/cards/${card.id}/status`, { action: 'lost' }); setAsking(null); reload(); }, t('Old card blocked. Your new card is ready to activate.'))}>{t('Yes, block it')}</Button></div>
        </Dialog>
      )}
      {report && <ReasonDialog title={t('Report a wrong charge')} detail={`${report.description} · ${money(report.amount)}`} confirm={t('Send report')} onClose={() => setReport(null)} onConfirm={(reason) => api.post(`/my/cards/${card.id}/entries/${report.id}/dispute`, { reason }).then(reload)} />}
      {split && (
        <Dialog title={t('Pay in parts')} onClose={() => setSplit(null)}>
          <div className="space-y-3"><p>{split.description} · {money(split.amount)}</p><p className="text-sm text-muted">{t('No interest. One part goes on each monthly bill.')}</p>{quick.notice}
            {[3, 6, 12].map((m) => <Button key={m} kind="soft" className="w-full" busy={quick.busy} onClick={() => quick.run(async () => { await api.post(`/my/cards/${card.id}/entries/${split.id}/instalments`, { months: m }); setSplit(null); reload(); }, t('Instalments are set.'))}>{t('{n} parts of {amount}', { n: digits(m), amount: money(Math.ceil(split.amount / m)) })}</Button>)}</div>
        </Dialog>
      )}
    </div>
  );
}

function UseCard({ card, data, reload, onCash }: { card: MyCard; data: Data; reload: () => void; onCash: () => void }) {
  const { t, money, digits } = useText();
  const [form, setForm] = useState({ shop: data.shops[0], amount: '', key: crypto.randomUUID() });
  const buy = useAction();
  const blocks = Math.floor(card.points / 100);
  return (
    <div className="grid items-start gap-5 lg:grid-cols-2">
      {data.demo && (
        <Card>
          <h2>{t('Try the card in a shop')}</h2><p className="mb-3 text-sm text-muted">{t('Demo only. In a real bank the shop’s card machine does this.')}</p>
          <Form onSubmit={() => buy.run(async () => { await api.post(`/my/cards/${card.id}/purchases`, { shop: form.shop, amount: form.amount }, form.key); setForm({ ...form, amount: '', key: crypto.randomUUID() }); reload(); }, t('Paid by card.'))}>
            <Select label={t('Shop')} value={form.shop} onChange={(e) => setForm({ ...form, shop: e.target.value, key: crypto.randomUUID() })}>{data.shops.map((s) => <option key={s}>{s}</option>)}</Select>
            <Input label={t('Amount in taka')} value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value, key: crypto.randomUUID() })} {...takaPattern} />
            {buy.notice}<Button type="submit" icon={ShoppingBag} busy={buy.busy}>{t('Pay by card')}</Button>
          </Form>
        </Card>
      )}
      <Card>
        <h2 className="mb-1">{t('Cash advance')}</h2><p className="mb-3 text-sm text-muted">{t('Up to half of your limit. You can take {amount} now.', { amount: money(Math.max(0, Math.min(card.credit_limit / 2 - card.cash_owed, card.credit_limit - card.balance))) })}</p>
        <Button kind="soft" icon={Banknote} onClick={onCash}>{t('Take cash')}</Button>
        <h2 className="mb-1 mt-6">{t('Points')}</h2><p className="mb-3 text-sm text-muted">{t('You get 1 point for each 100 taka. 100 points pay 25 taka of your bill.')}</p>
        <Button kind="soft" icon={Gift} disabled={!blocks} busy={buy.busy} onClick={() => buy.run(async () => { await api.post(`/my/cards/${card.id}/points`, {}, crypto.randomUUID()); reload(); }, t('Points used.'))}>{blocks ? t('Use {n} points', { n: digits(blocks * 100) }) : t('You need 100 points')}</Button>
      </Card>
    </div>
  );
}

const rule = (t: (s: string) => string): Record<string, string> => ({ age: t('You are 18 or older'), etin: t('You have an e-TIN'), kyc: t('Your papers are checked and an account is active'), history: t('No overdue bills in your credit history'), income: t('Your income is enough for this card'), debt: t('Your monthly debt leaves room for a card bill') });

function Apply({ products, onDone }: { products: Record<string, Product>; onDone: () => void }) {
  const { t, money, digits } = useText();
  const accounts = useLoad<Account[]>('/my/accounts');
  const active = accounts.data?.filter((a) => a.status === 'active') ?? [];
  const [form, setForm] = useState({ product: Object.keys(products)[0], birthDate: '', hasEtin: false, work: 'salaried', monthlyIncome: '', monthlyDebt: '0' });
  const [result, setResult] = useState<{ eligible: boolean; maxLimit: number; checks: { rule: string; ok: boolean }[] } | null>(null);
  const [request, setRequest] = useState({ limit: '', accountId: '', pin: '' });
  const check = useAction(), send = useAction();
  const set = (change: Partial<typeof form>) => { setForm({ ...form, ...change }); setResult(null); };
  const texts = rule(t);
  return (
    <Card>
      <h2 className="mb-3">{t('Can you get a credit card?')}</h2>
      <div className="mb-5 grid gap-3 lg:grid-cols-3">{Object.entries(products).map(([id, p]) => (
        <button key={id} type="button" aria-pressed={form.product === id} onClick={() => set({ product: id })} className={`rounded-2xl border p-4 text-left transition active:scale-95 ${form.product === id ? 'border-main-text bg-tint' : 'border-line hover:bg-tint'}`}>
          <span className="block text-lg font-semibold">{p.name}</span><span className="block text-sm text-muted">{t('Monthly income from {amount}', { amount: money(p.minIncome) })}</span><span className="block text-sm text-muted">{t('Limit up to {amount}', { amount: money(p.maxLimit) })}</span><span className="block text-sm text-muted">{t('{rate}% a year on unpaid bills', { rate: digits(p.annualRate) })}</span>
        </button>
      ))}</div>
      <div className="grid gap-8 lg:grid-cols-2">
        <Form onSubmit={() => check.run(async () => { const r = await api.post('/my/cards/eligibility', form); setResult(r); setRequest({ ...request, limit: r.maxLimit ? String(r.maxLimit / 100) : '' }); })}>
          <Input label={t('Birth date')} type="date" value={form.birthDate} onChange={(e) => set({ birthDate: e.target.value })} required />
          <Select label={t('Your work')} value={form.work} onChange={(e) => set({ work: e.target.value })}><option value="salaried">{t('Job with a salary')}</option><option value="business">{t('Business')}</option><option value="professional">{t('Professional, such as a doctor')}</option></Select>
          <Input label={t('Monthly income in taka')} value={form.monthlyIncome} onChange={(e) => set({ monthlyIncome: e.target.value })} {...takaPattern} />
          <Input label={t('Loan and card payments each month')} value={form.monthlyDebt} onChange={(e) => set({ monthlyDebt: e.target.value })} {...takaPattern} hint={t('Include other banks. Write 0 if you have none.')} />
          <label className="flex items-center gap-3"><input type="checkbox" className="size-5 accent-main" checked={form.hasEtin} onChange={(e) => set({ hasEtin: e.target.checked })} />{t('I have an e-TIN')}</label>
          {check.notice}<Button type="submit" busy={check.busy}>{t('Check')}</Button>
          <p className="text-sm text-muted">{t('Checking does not change your credit history.')}</p>
        </Form>
        {result && (
          <div className="pop space-y-4">
            <div><p className="text-xl font-semibold">{result.eligible ? t('Yes, you can apply') : t('Not yet')}</p>{result.eligible && <p>{t('Your limit can be up to {amount}.', { amount: money(result.maxLimit) })}</p>}</div>
            <ul className="space-y-2">{result.checks.map((c) => <li key={c.rule} className="flex items-center gap-2">{c.ok ? <Check size={20} className="shrink-0 text-good" aria-label={t('Yes')} /> : <X size={20} className="shrink-0 text-bad" aria-label={t('No')} />}{texts[c.rule]}</li>)}</ul>
            {result.eligible && (
              <Form onSubmit={() => send.run(async () => { await api.post('/my/cards/applications', { ...form, limit: request.limit, accountId: Number(request.accountId || active[0]?.id), pin: request.pin }); onDone(); }, t('Application sent.'))}>
                <Input label={t('Limit you want')} value={request.limit} onChange={(e) => setRequest({ ...request, limit: e.target.value })} {...takaPattern} />
                <Select label={t('Pay bills from')} value={request.accountId || String(active[0]?.id ?? '')} onChange={(e) => setRequest({ ...request, accountId: e.target.value })}>{active.map((a) => <option key={a.id} value={a.id}>{digits(a.account_number)}</option>)}</Select>
                <PinInput value={request.pin} onChange={(pin) => setRequest({ ...request, pin })} />
                {send.notice}<Button type="submit" busy={send.busy}>{t('Apply for this card')}</Button>
              </Form>
            )}
          </div>
        )}
      </div>
    </Card>
  );
}
