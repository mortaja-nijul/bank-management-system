import { Lock } from 'lucide-react';
import { useState } from 'react';
import { useMe } from '../App';
import { api, useLoad } from '../api';
import { useText } from '../text';
import { TwoStep } from './TwoStep';
import { Badge, Button, Card, Dialog, Form, Input, Loaded, Notice, Page, Table, useAction } from '../ui';

export function Security() {
  const { t, time } = useText();
  const { user, refresh } = useMe();
  const logins = useLoad<{ id?: number; success: boolean; ip: string; device: string; created_at: string }[]>('/my/logins');
  const [locking, setLocking] = useState(false);
  const [pin, setPin] = useState({ password: '', pin: '' });
  const [pass, setPass] = useState({ oldPassword: '', newPassword: '' });
  const lock = useAction(), savePin = useAction(), savePass = useAction();
  return (
    <Page title={t('Security')} intro={t('If something looks wrong, lock first and ask questions later.')}>
      <Card className={user.digital_locked ? '' : 'border-bad/40'}>
        <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-4">
          <div><h2>{t('Emergency lock')}</h2><p className="text-muted">{t('Stops all money from leaving, including transfers that are waiting. Money can still come in.')}</p></div>
          {user.digital_locked ? <Badge tone="bad">{t('Locked')}</Badge> : <Button kind="danger" icon={Lock} onClick={() => setLocking(true)}>{t('Lock my account')}</Button>}
        </div>
        {user.digital_locked && <div className="mt-3"><Notice tone="warn">{t('A risk officer must check who you are and unlock it.')}</Notice></div>}
      </Card>
      {user.is_demo && <Notice>{t('This is a shared demo login, so its PIN and password cannot be changed.')}</Notice>}
      <TwoStep />
      <div className="grid gap-5 lg:grid-cols-2">
        <Card>
          <h2 className="mb-3">{user.has_pin ? t('Change transaction PIN') : t('Set transaction PIN')}</h2>
          <Form onSubmit={() => savePin.run(async () => { await api.post('/my/pin', pin); setPin({ password: '', pin: '' }); await refresh(); }, t('PIN saved.'))}>
            <Input label={t('Your password')} type="password" value={pin.password} onChange={(e) => setPin({ ...pin, password: e.target.value })} autoComplete="current-password" required />
            <Input label={t('New 5-digit PIN')} type="password" value={pin.pin} onChange={(e) => setPin({ ...pin, pin: e.target.value })} inputMode="numeric" pattern="[0-9]{5}" maxLength={5} autoComplete="off" required />
            {savePin.notice}<Button type="submit" busy={savePin.busy} disabled={user.is_demo}>{t('Save PIN')}</Button>
          </Form>
        </Card>
        <Card>
          <h2 className="mb-3">{t('Change password')}</h2>
          <Form onSubmit={() => savePass.run(async () => { await api.post('/auth/change-password', pass); setPass({ oldPassword: '', newPassword: '' }); }, t('Password changed. Other devices are logged out.'))}>
            <Input label={t('Old password')} type="password" value={pass.oldPassword} onChange={(e) => setPass({ ...pass, oldPassword: e.target.value })} autoComplete="current-password" required />
            <Input label={t('New password')} type="password" value={pass.newPassword} onChange={(e) => setPass({ ...pass, newPassword: e.target.value })} autoComplete="new-password" minLength={8} required />
            {savePass.notice}<Button type="submit" busy={savePass.busy} disabled={user.is_demo}>{t('Change password')}</Button>
          </Form>
        </Card>
      </div>
      <Card>
        <h2 className="mb-3">{t('Recent logins')}</h2>
        <Loaded from={logins}>{(rows) => <Table rows={rows} columns={[
          { head: t('Time'), cell: (r) => time(r.created_at) },
          { head: t('Result'), cell: (r) => <Badge tone={r.success ? 'good' : 'bad'}>{r.success ? t('Logged in') : t('Wrong password or code')}</Badge> },
          { head: t('Device'), cell: (r) => <span className="line-clamp-1 break-all text-muted">{r.device}</span> },
        ]} />}</Loaded>
      </Card>
      {locking && (
        <Dialog title={t('Lock your account now?')} onClose={() => setLocking(false)}>
          <div className="space-y-4">
            <p>{t('No money can go out until a risk officer unlocks it. You cannot unlock it yourself.')}</p>
            {lock.notice}
            <Button kind="danger" icon={Lock} busy={lock.busy} onClick={() => lock.run(async () => { await api.post('/my/lock'); await refresh(); setLocking(false); }, t('Your account is locked.'))}>{t('Yes, lock it')}</Button>
          </div>
        </Dialog>
      )}
    </Page>
  );
}
