import { useState } from 'react';
import { api, useLoad } from '../api';
import { useText } from '../text';
import { Badge, Button, Dialog, Loaded } from '../ui';

type History = { paid_on_time: number; late_loan: number; unpaid_now: number; bills_on_time: number; late_bills: number; returned_cheques: number; loan_owed: number; card_owed: number; grade: 'none' | 'good' | 'fair' | 'poor' };

export function CreditHistory({ path }: { path: string }) {
  const { t, digits, money } = useText();
  const load = useLoad<History>(path);
  const grades = { none: [t('No history yet'), 'plain'], good: [t('Good'), 'good'], fair: [t('Some problems'), 'warn'], poor: [t('Many problems'), 'bad'] } as const;
  return (
    <Loaded from={load}>{(h) => (
      <>
        <Badge tone={grades[h.grade][1]}>{grades[h.grade][0]}</Badge>
        <dl className="mt-4 grid grid-cols-2 gap-x-6 gap-y-4">{[
          [t('Loan payments on time'), digits(h.paid_on_time)], [t('Late loan payments'), digits(h.late_loan)], [t('Card bills on time'), digits(h.bills_on_time)], [t('Late card bills'), digits(h.late_bills)],
          [t('Cheques that came back'), digits(h.returned_cheques)], [t('Late and still not paid'), digits(h.unpaid_now)], [t('Left to pay on loans'), money(h.loan_owed)], [t('Left to pay on cards'), money(h.card_owed)],
        ].map(([k, v]) => <div key={k}><dt className="text-sm text-muted">{k}</dt><dd className="font-semibold tabular-nums">{v}</dd></div>)}</dl>
      </>
    )}</Loaded>
  );
}

/** For staff who decide about loans and cards. Each look is written in the audit log. */
export function CreditButton({ userId, name }: { userId: number; name: string }) {
  const { t } = useText();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button kind="soft" onClick={() => setOpen(true)}>{t('Credit history')}</Button>
      {open && <Dialog title={name} onClose={() => setOpen(false)}><CreditHistory path={`/staff/credit-history/${userId}`} /></Dialog>}
    </>
  );
}

export type Branch = { id: number; name: string };
export const useBranches = () => useLoad<Branch[]>('/branches').data ?? [];
export type Papers = { birth_date: string; phone: string; address: string; occupation: string; nid_last4: string; nominee_name: string; nominee_relation: string; status: string; note: string | null };
export const savePapers = (form: object) => api.post('/my/kyc', form);
