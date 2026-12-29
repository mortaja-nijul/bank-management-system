import { X, type LucideIcon } from 'lucide-react';
import { createContext, useContext, useEffect, useId, useRef, useState, type FormEvent, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes } from 'react';
import { useText } from './text';

const cx = (...names: (string | false | undefined)[]) => names.filter(Boolean).join(' ');

export const Card = ({ children, className }: { children: ReactNode; className?: string }) => (
  <section className={cx('pop rounded-2xl border border-line bg-card p-5', className)}>{children}</section>
);

const kinds = {
  main: 'bg-main text-on-main hover:bg-main-hover',
  soft: 'border border-line bg-card text-ink hover:bg-tint',
  danger: 'bg-bad-tint text-bad hover:brightness-95',
};
export function Button({ kind = 'main', icon: Icon, busy, children, className, ...rest }: {
  kind?: keyof typeof kinds; icon?: LucideIcon; busy?: boolean; children: ReactNode; className?: string; type?: 'button' | 'submit'; disabled?: boolean; onClick?: () => void;
}) {
  return (
    <button type="button" {...rest} disabled={busy || rest.disabled}
      className={cx('inline-flex min-h-10 items-center justify-center gap-2 whitespace-nowrap rounded-xl px-4 py-2 text-sm font-semibold transition active:scale-95 disabled:opacity-60', kinds[kind], className)}>
      {Icon && <Icon size={17} aria-hidden />}{children}
    </button>
  );
}

const box = 'w-full min-h-11 rounded-xl border border-line bg-page px-3 py-2 text-ink placeholder:text-muted';
export function Input({ label, hint, className, ...rest }: { label: string; hint?: string } & InputHTMLAttributes<HTMLInputElement>) {
  const id = useId();
  return (
    <div className={className}>
      <label htmlFor={id} className="mb-1 block text-sm font-semibold">{label}</label>
      <input id={id} className={box} aria-describedby={hint ? `${id}-hint` : undefined} {...rest} />
      {hint && <p id={`${id}-hint`} className="mt-1 text-sm text-muted">{hint}</p>}
    </div>
  );
}
export function TextArea({ label, value, onChange, ...rest }: { label: string; value: string; onChange: (v: string) => void; required?: boolean; minLength?: number; maxLength?: number }) {
  const id = useId();
  return (
    <div>
      <label htmlFor={id} className="mb-1 block text-sm font-semibold">{label}</label>
      <textarea id={id} rows={3} className={box} value={value} onChange={(e) => onChange(e.target.value)} {...rest} />
    </div>
  );
}
export function Select({ label, children, className, ...rest }: { label: string; children: ReactNode } & SelectHTMLAttributes<HTMLSelectElement>) {
  const id = useId();
  return (
    <div className={className}>
      <label htmlFor={id} className="mb-1 block text-sm font-semibold">{label}</label>
      <select id={id} className={box} {...rest}>{children}</select>
    </div>
  );
}

const tones = { good: 'bg-good-tint text-good', bad: 'bg-bad-tint text-bad', warn: 'bg-warn-tint text-warn', plain: 'bg-tint text-main-text' };
const toneOf: Record<string, keyof typeof tones> = {
  active: 'good', completed: 'good', resolved: 'good', repaid: 'good', pending: 'warn', under_review: 'warn', submitted: 'warn', recommended: 'plain',
  locked: 'bad', inactive: 'warn', paid: 'good', part_paid: 'warn', overdue: 'bad', approved: 'good',
  processing: 'plain', returned: 'bad', matured: 'good', requested: 'warn', stopped: 'bad', finished: 'good', issued: 'good', unused: 'plain',
  in_progress: 'plain', open: 'warn', frozen: 'bad', closed: 'bad', rejected: 'bad', declined: 'bad',
};
export const Badge = ({ tone = 'plain', children }: { tone?: keyof typeof tones; children: ReactNode }) => (
  <span className={cx('inline-block whitespace-nowrap rounded-full px-2.5 py-0.5 text-xs font-semibold', tones[tone])}>{children}</span>
);
export function Status({ value }: { value: string }) {
  const { status } = useText();
  return <Badge tone={toneOf[value] ?? 'plain'}>{status(value)}</Badge>;
}

export const Notice = ({ tone = 'plain', children }: { tone?: keyof typeof tones; children: ReactNode }) => (
  <p role={tone === 'bad' ? 'alert' : undefined} className={cx('rounded-xl px-4 py-3 text-sm', tones[tone])}>{children}</p>
);

/** Shows "loading", an error, an empty message or the content. */
export function Loaded<T>({ from, empty, children }: { from: { data?: T; error?: string; reload: () => void }; empty?: string; children: (data: T) => ReactNode }) {
  const { t, message } = useText();
  if (from.error) return <div className="space-y-3"><Notice tone="bad">{message(from.error)}</Notice><Button kind="soft" onClick={from.reload}>{t('Try again')}</Button></div>;
  if (from.data === undefined) return <p className="py-6 text-muted">{t('Loading…')}</p>;
  if (empty && Array.isArray(from.data) && !from.data.length) return <p className="py-6 text-muted">{empty}</p>;
  return <>{children(from.data)}</>;
}

export type Column<R> = { head: string; cell: (row: R) => ReactNode; right?: boolean };
export function Table<R extends { id?: number | string }>({ rows, columns }: { rows: R[]; columns: Column<R>[] }) {
  return (
    <div className="-mx-5 overflow-x-auto px-5">
      <table className="stack-on-phone w-full text-sm">
        <thead><tr>{columns.map((c, i) => <th key={i} scope="col" className={cx('border-b border-line px-2 pb-2 text-left font-semibold text-muted first:pl-0 last:pr-0', c.right && 'text-right')}>{c.head}</th>)}</tr></thead>
        <tbody>
          {rows.map((r, n) => (
            <tr key={r.id ?? n} className="border-b border-line last:border-0">
              {columns.map((c, i) => <td key={i} data-head={c.head} className={cx('px-2 py-3 align-top first:pl-0 last:pr-0', c.right && 'whitespace-nowrap text-right tabular-nums')}><div>{c.cell(r)}</div></td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const { t } = useText();
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { ref.current?.showModal(); }, []);
  return (
    <dialog ref={ref} onClose={onClose} aria-label={title} className="pop w-[min(30rem,calc(100vw-2rem))] rounded-2xl border border-line bg-card p-6 text-ink">
      <div className="mb-4 flex items-start justify-between gap-4">
        <h2 className="text-lg">{title}</h2>
        <button type="button" onClick={() => ref.current?.close()} aria-label={t('Close')} className="rounded-lg p-1 hover:bg-tint"><X size={20} aria-hidden /></button>
      </div>
      {children}
    </dialog>
  );
}

const Toast = createContext<(text: string) => void>(() => {});
export const useToast = () => useContext(Toast);
export function ToastArea({ children }: { children: ReactNode }) {
  const [text, setText] = useState('');
  useEffect(() => { if (!text) return; const timer = setTimeout(() => setText(''), 5000); return () => clearTimeout(timer); }, [text]);
  return (
    <Toast value={setText}>
      {children}
      <div aria-live="polite" className="pointer-events-none fixed inset-x-0 bottom-24 z-50 md:bottom-6 flex justify-center px-4">
        {text && <div key={text} className="pop rounded-xl bg-ink px-5 py-3 text-sm font-semibold text-page">{text}</div>}
      </div>
    </Toast>
  );
}

/** Runs one action at a time, shows its error, and shows a short message when it worked. */
export function useAction() {
  const { message } = useText();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function run<T>(work: () => Promise<T>, done?: string): Promise<T | undefined> {
    setBusy(true); setError('');
    try {
      const result = await work();
      if (done) toast(done);
      return result;
    } catch (e) { setError(message((e as Error).message)); } finally { setBusy(false); }
  }
  return { busy, error, run, notice: error ? <Notice tone="bad">{error}</Notice> : null };
}

/** A form that never reloads the page. */
export const Form = ({ onSubmit, children, className }: { onSubmit: () => void; children: ReactNode; className?: string }) => (
  <form className={cx('space-y-4', className)} onSubmit={(e: FormEvent) => { e.preventDefault(); onSubmit(); }}>{children}</form>
);

/** Asks for a reason before a staff decision. The reason goes to the audit log. */
export function ReasonDialog({ title, detail, confirm, danger, onConfirm, onClose }: {
  title: string; detail?: ReactNode; confirm: string; danger?: boolean; onConfirm: (reason: string) => Promise<unknown>; onClose: () => void;
}) {
  const { t } = useText();
  const [reason, setReason] = useState('');
  const action = useAction();
  return (
    <Dialog title={title} onClose={onClose}>
      <Form onSubmit={() => action.run(async () => { await onConfirm(reason); onClose(); }, t('Done.'))}>
        {detail && <div className="text-sm text-muted">{detail}</div>}
        <TextArea label={t('Reason')} value={reason} onChange={setReason} required minLength={5} maxLength={500} />
        {action.notice}
        <Button type="submit" kind={danger ? 'danger' : 'main'} busy={action.busy}>{confirm}</Button>
      </Form>
    </Dialog>
  );
}

export function Page({ title, intro, action, children }: { title: string; intro?: string; action?: ReactNode; children: ReactNode }) {
  return (
    <div className="space-y-5">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div><h1>{title}</h1>{intro && <p className="mt-1 max-w-2xl text-muted">{intro}</p>}</div>
        {action}
      </header>
      {children}
    </div>
  );
}
export const Stat = ({ value, label, tone }: { value: ReactNode; label: string; tone?: 'bad' }) => (
  <Card><div className={cx('text-3xl font-semibold tabular-nums', tone === 'bad' && 'text-bad')}>{value}</div><div className="text-sm text-muted">{label}</div></Card>
);
