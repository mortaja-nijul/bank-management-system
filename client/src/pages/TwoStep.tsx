import { useState } from 'react';
import { useMe } from '../App';
import { api, useLoad } from '../api';
import { useText } from '../text';
import { Badge, Button, Card, Dialog, Form, Input, Notice, useAction } from '../ui';

export function TwoStep() {
  const { t } = useText();
  const { user } = useMe();
  const load = useLoad<{ on: boolean }>('/my/two-step');
  const [setup, setSetup] = useState<{ secret: string; link: string } | null>(null);
  const [codes, setCodes] = useState<string[] | null>(null);
  const [turningOff, setTurningOff] = useState(false);
  const [form, setForm] = useState({ code: '', password: '' });
  const action = useAction();
  const on = load.data?.on;
  return (
    <Card>
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-4">
        <div><div className="flex items-center gap-3"><h2>{t('Two-step login')}</h2>{on && <Badge tone="good">{t('On')}</Badge>}</div><p className="text-muted">{t('Your password and a code from an app on your phone. A stolen password or SIM card is not enough.')}</p></div>
        {on ? <Button kind="danger" onClick={() => { setForm({ code: '', password: '' }); setTurningOff(true); }}>{t('Turn off')}</Button>
          : <Button disabled={user.is_demo || on === undefined} busy={action.busy} onClick={() => action.run(async () => { setForm({ code: '', password: '' }); setSetup(await api.post('/my/two-step/start')); })}>{t('Turn on')}</Button>}
      </div>
      {!setup && !turningOff && action.notice}
      {setup && (
        <Dialog title={t('Turn on two-step login')} onClose={() => setSetup(null)}>
          <Form onSubmit={() => action.run(async () => { const done = await api.post<{ recoveryCodes: string[] }>('/my/two-step/confirm', { code: form.code }); setCodes(done.recoveryCodes); setSetup(null); load.reload(); }, t('Two-step login is on.'))}>
            <p>{t('1. Open an authenticator app and add this key.')}</p>
            <p className="select-all break-all rounded-xl bg-tint p-4 text-center font-mono text-lg font-semibold tracking-wider">{setup.secret.match(/.{4}/g)!.join(' ')}</p>
            <p><a className="font-semibold text-main-text underline underline-offset-4" href={setup.link}>{t('Or open it in the app on this phone')}</a></p>
            <Input label={t('2. Write the 6-digit code from the app')} value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value })} inputMode="numeric" pattern="[0-9]{6}" maxLength={6} autoComplete="one-time-code" required />
            {action.notice}<Button type="submit" busy={action.busy}>{t('Turn on')}</Button>
          </Form>
        </Dialog>
      )}
      {codes && (
        <Dialog title={t('Save these codes')} onClose={() => setCodes(null)}>
          <div className="space-y-4">
            <p>{t('If you lose your phone, each code logs you in once. We show them only now.')}</p>
            <ul className="grid grid-cols-2 gap-2 rounded-xl bg-tint p-4 text-center font-mono font-semibold">{codes.map((c) => <li key={c} className="select-all">{c}</li>)}</ul>
            <Notice tone="warn">{t('Write them on paper. Do not send them to anyone.')}</Notice>
            <Button onClick={() => setCodes(null)}>{t('I saved them')}</Button>
          </div>
        </Dialog>
      )}
      {turningOff && (
        <Dialog title={t('Turn off two-step login')} onClose={() => setTurningOff(false)}>
          <Form onSubmit={() => action.run(async () => { await api.post('/my/two-step/off', form); setTurningOff(false); load.reload(); }, t('Two-step login is off.'))}>
            <Input label={t('Your password')} type="password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} autoComplete="current-password" required />
            <Input label={t('Code from the app, or a saved code')} value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value })} maxLength={20} autoComplete="one-time-code" required />
            {action.notice}<Button type="submit" kind="danger" busy={action.busy}>{t('Turn off')}</Button>
          </Form>
        </Dialog>
      )}
    </Card>
  );
}
