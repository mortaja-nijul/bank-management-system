import { useEffect } from 'react';
import { api, useLoad } from '../api';
import { useText } from '../text';
import { Card, Loaded, Page } from '../ui';

export function Alerts() {
  const { t, message, time } = useText();
  const alerts = useLoad<{ id: number; message: string; is_read: boolean; created_at: string }[]>('/notifications');
  useEffect(() => { if (alerts.data?.some((a) => !a.is_read)) void api.post('/notifications/read'); }, [alerts.data]);
  return (
    <Page title={t('Alerts')} intro={t('You get an alert for every change to your money or login.')}>
      <Card>
        <Loaded from={alerts} empty={t('No alerts yet.')}>{(rows) => (
          <ul>{rows.map((a) => (
            <li key={a.id} className="flex gap-3 border-b border-line py-3 last:border-0">
              <span className={`mt-2 size-2 shrink-0 rounded-full ${a.is_read ? 'bg-line' : 'bg-main'}`} />
              <div><p>{message(a.message)}</p><p className="text-sm text-muted">{time(a.created_at)}</p></div>
            </li>
          ))}</ul>
        )}</Loaded>
      </Card>
    </Page>
  );
}
