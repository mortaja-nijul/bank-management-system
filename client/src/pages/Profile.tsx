import { useState } from 'react';
import { useLoad } from '../api';
import { useText } from '../text';
import { Button, Card, Form, Input, Loaded, Notice, Page, Select, Status, useAction } from '../ui';
import { CreditHistory, savePapers, type Papers } from './CreditHistory';

const relations = ['Father', 'Mother', 'Husband or wife', 'Child', 'Brother or sister', 'Other'];

export function Profile() {
  const { t, date, digits } = useText();
  const load = useLoad<{ papers: Papers | null }>('/my/kyc');
  const [editing, setEditing] = useState(false);
  return (
    <Page title={t('My profile')} intro={t('The bank must know who you are before it opens an account.')}>
      <div className="grid items-start gap-5 lg:grid-cols-2">
        <Loaded from={load}>{({ papers: p }) => (
          <Card>
            <div className="mb-3 flex items-center justify-between gap-3"><h2>{t('Your papers')}</h2>{p && <Status value={p.status} />}</div>
            {p?.status === 'declined' && <div className="mb-4"><Notice tone="bad">{t('Sent back. Reason: {reason}', { reason: p.note ?? '' })}</Notice></div>}
            {p && !editing && p.status !== 'declined' ? (
              <>
                <dl className="grid grid-cols-2 gap-x-6 gap-y-4">{[
                  [t('Birth date'), date(p.birth_date)], [t('Mobile number'), digits(p.phone)], [t('Work'), p.occupation], [t('National ID'), `•••• ${digits(p.nid_last4)}`], [t('Address'), p.address], [t('Nominee'), `${p.nominee_name} (${t(p.nominee_relation)})`],
                ].map(([k, v]) => <div key={k} className="min-w-0"><dt className="text-sm text-muted">{k}</dt><dd className="break-words font-semibold">{v}</dd></div>)}</dl>
                <Button kind="soft" className="mt-5" onClick={() => setEditing(true)}>{t('Change my papers')}</Button>
              </>
            ) : <PapersForm onDone={() => { setEditing(false); load.reload(); }} />}
          </Card>
        )}</Loaded>
        <Card>
          <h2>{t('Credit history')}</h2>
          <p className="mb-3 text-sm text-muted">{t('The bank looks at this when you ask for a loan or a credit card.')}</p>
          <CreditHistory path="/my/credit-history" />
        </Card>
      </div>
    </Page>
  );
}

function PapersForm({ onDone }: { onDone: () => void }) {
  const { t } = useText();
  const [form, setForm] = useState({ birthDate: '', phone: '', address: '', occupation: '', nid: '', nomineeName: '', nomineeRelation: 'Mother' });
  const action = useAction();
  const set = (name: keyof typeof form) => ({ value: form[name], onChange: (e: { target: { value: string } }) => setForm({ ...form, [name]: e.target.value }), required: true });
  return (
    <Form onSubmit={() => action.run(async () => { await savePapers(form); onDone(); }, t('Papers sent. The manager will check them.'))}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Input label={t('Birth date')} type="date" {...set('birthDate')} />
        <Input label={t('Mobile number')} inputMode="numeric" pattern="01[3-9][0-9]{8}" maxLength={11} placeholder="017XXXXXXXX" {...set('phone')} />
        <Input label={t('Work')} minLength={2} maxLength={80} {...set('occupation')} />
        <Input label={t('National ID number')} inputMode="numeric" pattern="[0-9]{10}|[0-9]{13}|[0-9]{17}" maxLength={17} autoComplete="off" {...set('nid')} />
      </div>
      <Notice>{t('This is a demo. Use a made-up ID number, such as 1234567890. Only the last 4 digits are kept.')}</Notice>
      <Input label={t('Address')} minLength={10} maxLength={300} {...set('address')} />
      <div className="grid gap-4 sm:grid-cols-2">
        <Input label={t('Nominee')} hint={t('This person gets the money after you.')} minLength={2} maxLength={100} {...set('nomineeName')} />
        <Select label={t('Who is this person to you?')} {...set('nomineeRelation')}>{relations.map((r) => <option key={r} value={r}>{t(r)}</option>)}</Select>
      </div>
      {action.notice}<Button type="submit" busy={action.busy}>{t('Send my papers')}</Button>
    </Form>
  );
}
