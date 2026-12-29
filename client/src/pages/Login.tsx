import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { LookSwitches, Mark } from '../App';
import { api, useLoad } from '../api';
import { useText } from '../text';
import { Button, Form, Input, useAction } from '../ui';

type Demo = { logins: { full_name: string; email: string; role: string }[]; password: string };

export function Login({ onLogin }: { onLogin: () => Promise<void> }) {
  const { t, status } = useText();
  const go = useNavigate();
  const demo = useLoad<Demo>('/demo-logins');
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [form, setForm] = useState({ fullName: '', email: '', password: '' });
  const action = useAction();
  const set = (name: keyof typeof form) => (e: { target: { value: string } }) => setForm({ ...form, [name]: e.target.value });

  const enter = (email: string, password: string) => action.run(async () => { await api.post('/auth/login', { email, password }); go('/'); await onLogin(); });
  const submit = () => mode === 'login' ? enter(form.email, form.password)
    : action.run(async () => { await api.post('/auth/register', form); await api.post('/auth/login', { email: form.email, password: form.password }); go('/'); await onLogin(); }, t('Welcome! Set your PIN, then open an account.'));

  return (
    <div className="grid min-h-screen lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
      <div className="flex flex-col justify-between gap-10 bg-[#1d4fa8] p-10 text-white">
        <div className="flex items-center gap-3 text-lg font-semibold"><Mark size={44} />{t('Bank of North Bengal')}</div>
        <div>
          <p className="max-w-md text-[2.600rem] font-semibold leading-[1.120]">{t('Every person sees only their own work.')}</p>
          <p className="mt-5 max-w-sm text-white/90">{t('One bank, eight roles. Try each login and see how the work passes from one person to the next.')}</p>
        </div>
        <p className="text-sm text-white/90">{t('Demo project. All people, accounts and money are made up.')}</p>
      </div>
      <div className="flex flex-col p-6">
        <div className="flex justify-end gap-1"><LookSwitches /></div>
        <div className="m-auto w-full max-w-lg space-y-7 py-6">
          <div className="pop">
            <h1 className="mb-4">{mode === 'login' ? t('Log in') : t('Create a customer login')}</h1>
            <Form onSubmit={submit}>
              {mode === 'register' && <Input label={t('Full name')} value={form.fullName} onChange={set('fullName')} autoComplete="name" required minLength={2} />}
              <Input label={t('Email')} type="email" value={form.email} onChange={set('email')} autoComplete="username" required />
              <Input label={t('Password')} type="password" value={form.password} onChange={set('password')} required autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                hint={mode === 'register' ? t('At least 8 characters, with letters and numbers.') : undefined} />
              {action.notice}
              <div className="flex flex-wrap items-center gap-3">
                <Button type="submit" busy={action.busy}>{mode === 'login' ? t('Log in') : t('Create login')}</Button>
                <button type="button" className="text-sm font-semibold text-main-text underline underline-offset-4" onClick={() => setMode(mode === 'login' ? 'register' : 'login')}>
                  {mode === 'login' ? t('New customer? Create a login') : t('I already have a login')}
                </button>
              </div>
            </Form>
          </div>
          {!!demo.data?.logins.length && (
            <div className="pop">
              <h2>{t('Or try one role')}</h2>
              <p className="mb-3 text-sm text-muted">{t('One click logs you in. No password needed.')}</p>
              <div className="grid grid-cols-3 gap-2">
                {demo.data.logins.map((d) => (
                  <button key={d.email} type="button" disabled={action.busy} onClick={() => enter(d.email, demo.data!.password)}
                    className="rounded-2xl border border-line bg-card px-3 py-2.5 text-left transition hover:border-main-text hover:bg-tint active:scale-95 disabled:opacity-60">
                    <span className="block text-sm font-semibold">{status(d.role)}</span><span className="block truncate text-xs text-muted">{d.full_name}</span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
