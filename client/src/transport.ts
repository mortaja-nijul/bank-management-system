export type Answer = { status: number; body: any };

/** Sends one request to the server. The preview build replaces only this file. */
export async function transport(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Answer> {
  const res = await fetch(`/api${path}`, {
    method,
    headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

export function openStatement(accountId: number) {
  window.location.assign(`/api/my/accounts/${accountId}/statement.pdf`);
}
export const isPreview = false;
