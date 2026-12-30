import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { LookSwitches } from '../App';
import { api, useLoad } from '../api';
import { Mark } from '../Mark';
import { useText } from '../text';
import { Button, Form, Input, useAction } from '../ui';

type Demo = { logins: { full_name: string; email: string; role: string }[]; password: string };

export function Login({ onLogin }: { onLogin: () => Promise<void> }) {
  const { t, status, language } = useText();
  const go = useNavigate();
  const demo = useLoad<Demo>('/demo-logins');
  const [mode, setMode] = useState<'login' | 'register' | 'code'>('login');
  const [form, setForm] = useState({ fullName: '', email: '', password: '', code: '' });
  const action = useAction();
  const set = (name: keyof typeof form) => (e: { target: { value: string } }) => setForm({ ...form, [name]: e.target.value });

  const enter = (email: string, password: string) => action.run(async () => { if ((await api.post('/auth/login', { email, password })).needsCode) { setMode('code'); return; } go('/'); await onLogin(); });
  const submit = () => mode === 'code' ? action.run(async () => { await api.post('/auth/code', { code: form.code }); go('/'); await onLogin(); })
    : mode === 'login' ? enter(form.email, form.password)
    : action.run(async () => { await api.post('/auth/register', form); await api.post('/auth/login', { email: form.email, password: form.password }); go('/'); await onLogin(); }, t('Welcome! Set your PIN, then open an account.'));

  return (
    <div className="grid min-h-screen lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
      <div className="flex flex-col justify-between gap-10 bg-[#1d4fa8] p-10 text-white">
        <div className="flex items-center gap-3 text-lg font-semibold"><Mark size={56} on="white" />{t('Bank of North Bengal')}</div>
        <div>
          <p className="max-w-md text-balance text-[2.750rem] font-semibold leading-[1.120]">{language === 'bn' ? 'উত্তরের আস্থা' : 'The trust of the north.'}</p>
          <p className="mt-3 text-xl">{language === 'bn' ? 'The trust of the north.' : 'উত্তরের আস্থা'}</p>
          <p className="mt-8 max-w-sm text-white/90">{t('Accounts, cards, loans and payments for the people of the north.')}</p>
        </div>
        <div className="border-t border-white/25 pt-4 text-sm text-white/90">
          <p>{t('Demo project. All people, accounts and money are made up.')}</p>
          <p className="mt-1">{t('Designed and built by')} <a href="https://github.com/mortaja-nijul" target="_blank" rel="noreferrer" className="font-semibold text-white underline underline-offset-4">Mortaja Nijul</a></p>
        </div>
      </div>
      <div className="flex flex-col p-6">
        <div className="flex justify-end gap-1"><LookSwitches /></div>
        <div className="m-auto w-full max-w-lg space-y-7 py-6">
          {mode === 'code' && (
            <div className="pop">
              <h1 className="mb-1">{t('One more step')}</h1>
              <p className="mb-4 text-muted">{t('Open your authenticator app and write the code you see.')}</p>
              <Form onSubmit={submit}>
                <Input label={t('Code from the app, or a saved code')} value={form.code} onChange={set('code')} autoComplete="one-time-code" maxLength={10} autoFocus required />
                {action.notice}
                <div className="flex flex-wrap items-center gap-3"><Button type="submit" busy={action.busy}>{t('Log in')}</Button><button type="button" className="text-sm font-semibold text-main-text underline underline-offset-4" onClick={() => { setMode('login'); setForm({ ...form, password: '', code: '' }); }}>{t('Back')}</button></div>
              </Form>
            </div>
          )}
          {mode !== 'code' && <div className="pop">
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
          </div>}
          {mode !== 'code' && !!demo.data?.logins.length && (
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
