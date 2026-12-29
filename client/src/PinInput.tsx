import { useMe } from './App';
import { useLoad } from './api';
import { useText } from './text';
import { Input } from './ui';

export function PinInput({ value, onChange, autoFocus }: { value: string; onChange: (pin: string) => void; autoFocus?: boolean }) {
  const { t, digits } = useText();
  const { user } = useMe();
  const demo = useLoad<{ pin?: string }>(user.is_demo ? '/demo-logins' : null);
  return (
    <Input label={t('Your 5-digit PIN')} type="password" value={value} onChange={(e) => onChange(e.target.value)} inputMode="numeric" pattern="[0-9]{5}" maxLength={5} autoComplete="off" autoFocus={autoFocus} required
      hint={demo.data?.pin ? t('Demo PIN: {pin}', { pin: digits(demo.data.pin) }) : t('Bank staff will never ask for your PIN.')} />
  );
}
