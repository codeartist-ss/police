let token = sessionStorage.getItem('police.token') ?? '';
export const hasToken = () => !!token;
export function setToken(t: string) {
  token = t;
  if (t) sessionStorage.setItem('police.token', t); else sessionStorage.removeItem('police.token');
}
export interface ApiResult { status: number; ok: boolean; json: any }
export async function api(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<ApiResult> {
  const r = await fetch(path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let json: any = {};
  try { json = await r.json(); } catch { /* empty */ }
  return { status: r.status, ok: r.ok, json };
}
export const rs = (n: number) => 'Rs. ' + Math.round(n).toLocaleString('en-US');
export const clock = (ts: number) => new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
