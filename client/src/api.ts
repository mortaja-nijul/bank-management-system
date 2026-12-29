import { useCallback, useEffect, useState } from 'react';
import { transport } from './transport';

/** Called when the login has ended, so the app can show the login page. */
export const session = { ended: () => {} };

async function send<T = any>(method: string, path: string, body?: unknown, paymentKey?: string): Promise<T> {
  let answer;
  try {
    answer = await transport(method, path, body, paymentKey ? { 'Idempotency-Key': paymentKey } : {});
  } catch {
    throw new Error('Could not reach the bank. Check your connection and try again.');
  }
  if (answer.status === 401 && !path.startsWith('/auth')) session.ended();
  if (answer.status >= 400) throw new Error(answer.body.error ?? 'Something went wrong. Check your history before trying again.');
  return answer.body;
}
export const api = {
  get: <T = any>(path: string) => send<T>('GET', path),
  post: <T = any>(path: string, body: unknown = {}, paymentKey?: string) => send<T>('POST', path, body, paymentKey),
  patch: <T = any>(path: string, body: unknown) => send<T>('PATCH', path, body),
  remove: <T = any>(path: string) => send<T>('DELETE', path),
};

/** Loads data for a screen. reload() asks the server again. */
export function useLoad<T = any>(path: string | null) {
  const [state, setState] = useState<{ path: string | null; data?: T; error?: string }>({ path });
  const [turn, setTurn] = useState(0);
  useEffect(() => {
    if (!path) return;
    let current = true; // ignore an old answer that arrives after a newer request
    api.get<T>(path).then((data) => current && setState({ path, data }), (e: Error) => current && setState({ path, error: e.message }));
    return () => { current = false; };
  }, [path, turn]);
  const reload = useCallback(() => setTurn((n) => n + 1), []);
  const fresh = state.path === path;
  return { data: fresh ? state.data : undefined, error: fresh ? state.error : undefined, reload };
}
