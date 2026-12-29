import { Banknote, Check, Globe, Lock, LockOpen, ShoppingBag, Store, TriangleAlert } from 'lucide-react';
import { useState } from 'react';
import { api, useLoad } from '../api';
import { useText } from '../text';
import { Button, Card, Dialog, Input, Loaded, Notice, Select, Status, useAction } from '../ui';
import { PinDialog, Plastic } from './Cards';
import type { Account } from './CustomerHome';

type Debit = { id: number; account_id: number; last4: string | null; status: string; atm_on: boolean; shop_on: boolean; online_on: boolean; account_number: string; balance: number };
type Data = { cards: Debit[]; demo: boolean; limits: { atm: number; shop: number } };
type Place = 'atm' | 'shop' | 'online';

export function DebitCards() {
  const { t, digits } = useText();
  const load = useLoad<Data>('/my/debit-cards');
  const accounts = useLoad<Account[]>('/my/accounts');
  const [asking, setAsking] = useState(false);
  const [account, setAccount] = useState('');
  return (
    <Loaded from={load}>{(d) => {
      const free = accounts.data?.filter((a) => a.status === 'active' && !d.cards.some((c) => c.account_id === a.id && c.status !== 'declined')) ?? [];
      return (
        <section className="space-y-5" aria-labelledby="debit-title">
          <div className="flex flex-wrap items-center justify-between gap-3"><h2 id="debit-title" className="text-xl">{t('Debit cards')}</h2>{free.length > 0 && <Button kind="soft" onClick={() => setAsking(true)}>{t('Ask for a debit card')}</Button>}</div>
          {d.cards.map((c) => (c.last4 ? <OneDebit key={c.id} card={c} data={d} reload={load.reload} /> : <Card key={c.id}><div className="flex items-center justify-between gap-4"><p>{t('Debit card for account {number}', { number: digits(c.account_number) })}</p><Status value={c.status} /></div></Card>))}
          {!d.cards.length && <p className="text-muted">{t('A debit card uses the money in your account. There is no bill and no interest.')}</p>}
          {asking && <PinDialog title={t('Ask for a debit card')} confirm={t('Send request')} done={t('Request sent. The card officer will check it.')} onClose={() => setAsking(false)} onConfirm={(pin) => api.post('/my/debit-cards', { accountId: Number(account || free[0].id), pin }).then(load.reload)}>
            <Select label={t('Account')} value={account || String(free[0]?.id ?? '')} onChange={(e) => setAccount(e.target.value)}>{free.map((a) => <option key={a.id} value={a.id}>{digits(a.account_number)}</option>)}</Select></PinDialog>}
        </section>
      );
    }}</Loaded>
  );
}

function OneDebit({ card: c, data, reload }: { card: Debit; data: Data; reload: () => void }) {
  const { t, money } = useText();
  const [asking, setAsking] = useState<null | 'activate' | 'unlock' | 'lost' | Place>(null);
  const [use, setUse] = useState<{ place: Place; amount: string; key: string }>({ place: 'atm', amount: '', key: crypto.randomUUID() });
  const quick = useAction(), pay = useAction();
  const status = (action: string) => (pin?: string) => api.post(`/my/debit-cards/${c.id}/status`, { action, pin }).then(reload);
  const switches: [Place, string, typeof Store, boolean][] = [['atm', t('Cash machines'), Banknote, c.atm_on], ['shop', t('Shops'), Store, c.shop_on], ['online', t('Online'), Globe, c.online_on]];
  return (
    <div className="grid gap-5 lg:grid-cols-[auto_1fr]">
      <div className="space-y-3 lg:w-96">
        <Plastic name={t('Debit card')} last4={c.last4!} active={c.status === 'active'} label={t('Balance')} amount={c.balance} dark />
        {c.status === 'inactive' && <Notice tone="warn">{t('This card is new. Activate it to start.')}</Notice>}{quick.notice}
        <div className="flex flex-wrap gap-2">
          {c.status === 'inactive' && <Button icon={Check} onClick={() => setAsking('activate')}>{t('Activate')}</Button>}
          {c.status === 'active' && <Button kind="soft" icon={Lock} busy={quick.busy} onClick={() => quick.run(() => status('lock')(), t('Card locked.'))}>{t('Lock card')}</Button>}
          {c.status === 'locked' && <Button icon={LockOpen} onClick={() => setAsking('unlock')}>{t('Unlock card')}</Button>}
          <Button kind="danger" icon={TriangleAlert} onClick={() => setAsking('lost')}>{t('Lost or stolen')}</Button>
        </div>
      </div>
      <Card>
        <h3 className="mb-1 font-semibold">{t('Where this card works')}</h3>
        <ul className="divide-y divide-line">{switches.map(([place, name, Icon, on]) => (
          <li key={place} className="flex items-center gap-3 py-3"><Icon size={20} className="text-muted" aria-hidden /><span className="flex-1" id={`${place}-${c.id}`}>{name}</span>
            <button type="button" role="switch" aria-checked={on} aria-labelledby={`${place}-${c.id}`} disabled={quick.busy} className={`relative h-8 w-14 rounded-full border transition ${on ? 'border-main bg-main' : 'border-muted bg-page'}`}
              onClick={() => (on ? quick.run(async () => { await api.post(`/my/debit-cards/${c.id}/switch`, { place, on: false }); reload(); }, t('Switched off.')) : setAsking(place))}><span className={`absolute top-1 size-[22px] rounded-full transition-all ${on ? 'left-[28px] bg-white' : 'left-1 bg-muted'}`} /></button></li>
        ))}</ul>
        <p className="text-sm text-muted">{t('Each day: up to {atm} in cash and {shop} in shops.', { atm: money(data.limits.atm), shop: money(data.limits.shop) })}</p>
        {data.demo && c.status === 'active' && (
          <form className="mt-4 flex flex-wrap items-end gap-3 border-t border-line pt-4" onSubmit={(e) => { e.preventDefault(); void pay.run(async () => { await api.post(`/my/debit-cards/${c.id}/use`, { place: use.place, amount: use.amount }, use.key); setUse({ ...use, amount: '', key: crypto.randomUUID() }); reload(); }, t('Done.')); }}>
            <Select className="w-44" label={t('Try the card at')} value={use.place} onChange={(e) => setUse({ ...use, place: e.target.value as Place, key: crypto.randomUUID() })}><option value="atm">{t('Cash machine')}</option><option value="shop">{t('Shop')}</option><option value="online">{t('Online shop')}</option></Select>
            <Input className="w-40" label={t('Amount in taka')} value={use.amount} onChange={(e) => setUse({ ...use, amount: e.target.value, key: crypto.randomUUID() })} inputMode="decimal" pattern="[0-9]{1,9}([.][0-9]{1,2})?" required />
            <Button type="submit" icon={ShoppingBag} busy={pay.busy}>{t('Use card')}</Button>{pay.error && <div className="w-full">{pay.notice}</div>}
          </form>
        )}
      </Card>
      {(asking === 'activate' || asking === 'unlock') && <PinDialog title={asking === 'activate' ? t('Activate your card') : t('Unlock card')} confirm={asking === 'activate' ? t('Activate') : t('Unlock card')} done={t('Your card is active.')} onClose={() => setAsking(null)} onConfirm={status(asking)} />}
      {(asking === 'atm' || asking === 'shop' || asking === 'online') && <PinDialog title={t('Switch this on?')} confirm={t('Switch on')} done={t('Switched on.')} onClose={() => setAsking(null)} onConfirm={(pin) => api.post(`/my/debit-cards/${c.id}/switch`, { place: asking, on: true, pin }).then(reload)} />}
      {asking === 'lost' && <Dialog title={t('Block this card for good?')} onClose={() => setAsking(null)}><div className="space-y-4"><p>{t('The old number stops working now. You get a new card with a new number.')}</p>{quick.notice}<Button kind="danger" busy={quick.busy} onClick={() => quick.run(async () => { await status('lost')(); setAsking(null); }, t('Old card blocked. Your new card is ready to activate.'))}>{t('Yes, block it')}</Button></div></Dialog>}
    </div>
  );
}
