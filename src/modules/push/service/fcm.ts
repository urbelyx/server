// Отправка через Firebase Cloud Messaging HTTP v1 без сторонних библиотек: подпись сервисного ключа — node:crypto.
// Ключ читается из файла на сервере (PUSH_FCM_KEY_FILE), в репозиторий и журнал не попадает; токены в журнал не пишутся.
// Формат: https://firebase.google.com/docs/reference/fcm/rest/v1/projects.messages (ошибка UNREGISTERED — ключ устройства умер).
// Что повторять и как скоро: https://firebase.google.com/docs/cloud-messaging/scale-fcm (429 — от минуты, 5xx — от 10 секунд, прочие отказы не повторять).
import { createSign } from 'node:crypto';
import { readFileSync } from 'node:fs';

const SCOPE = 'https://www.googleapis.com/auth/firebase.messaging';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const TIMEOUT_MS = 10_000;
const MAX_DATA_BYTES = 3500;
/** Раньше повторять Google не советует. */
export const RETRY_SEC = 10;
const RETRY_BUSY_SEC = 60;

export interface ServiceAccount {
  projectId: string;
  clientEmail: string;
  privateKey: string;
}

export interface SendResult {
  ok: boolean;
  /** Ключ устройства больше не действует — удалить. */
  dead?: boolean;
  status?: number;
  code?: string;
  /** Повтор поможет, но не раньше чем через столько секунд. Нет — такой отказ повтором не исправить. */
  wait?: number;
}

export interface Sender {
  send(m: { token: string; data: Record<string, string>; highPriority: boolean; ttlSeconds: number }): Promise<SendResult>;
}

export function parseServiceAccount(text: string): ServiceAccount | null {
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(text) as Record<string, unknown>;
  } catch {
    return null;
  }
  const projectId = String(raw.project_id ?? '');
  const clientEmail = String(raw.client_email ?? '');
  const privateKey = String(raw.private_key ?? '');
  if (!/^[a-z][a-z0-9-]{4,61}$/.test(projectId) || !clientEmail.includes('@') || !privateKey.includes('PRIVATE KEY')) return null;
  return { projectId, clientEmail, privateKey };
}

const b64 = (v: string) => Buffer.from(v).toString('base64url');

/** 401 — наш вход устарел: следующая попытка войдёт заново. */
function waitSec(status: number, retryAfter: string | null): number | undefined {
  if (status !== 401 && status !== 429 && status < 500) return undefined;
  return Math.max(Number(retryAfter) || 0, status === 429 ? RETRY_BUSY_SEC : RETRY_SEC);
}

function classify(status: number, body: unknown, retryAfter: string | null): SendResult {
  if (status >= 200 && status < 300) return { ok: true };
  const error = (body as { error?: { status?: string; details?: { errorCode?: string }[] } } | null)?.error;
  const detail = error?.details?.find((d) => d?.errorCode)?.errorCode ?? '';
  const code = detail || error?.status || 'unknown';
  return { ok: false, dead: status === 404 || detail === 'UNREGISTERED', status, code, wait: waitSec(status, retryAfter) };
}

export function createFcmSender(account: ServiceAccount, fetchImpl: typeof fetch = fetch, now = () => Date.now()): Sender {
  let cached: { token: string; until: number } | null = null;
  async function accessToken(): Promise<string> {
    if (cached && cached.until - 60_000 > now()) return cached.token;
    const iat = Math.floor(now() / 1000);
    const head = b64(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
    const claims = b64(JSON.stringify({ iss: account.clientEmail, scope: SCOPE, aud: TOKEN_URL, iat, exp: iat + 3600 }));
    const signature = createSign('RSA-SHA256').update(`${head}.${claims}`).sign(account.privateKey).toString('base64url');
    const res = await fetchImpl(TOKEN_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${head}.${claims}.${signature}` }).toString(),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const json = (await res.json().catch(() => null)) as { access_token?: string; expires_in?: number } | null;
    if (!res.ok || !json?.access_token) throw new Error(`FCM: вход не удался, HTTP ${res.status}`);
    cached = { token: json.access_token, until: now() + Number(json.expires_in ?? 3600) * 1000 };
    return cached.token;
  }
  return {
    async send({ token, data, highPriority, ttlSeconds }) {
      if (Buffer.byteLength(JSON.stringify(data)) > MAX_DATA_BYTES) return { ok: false, code: 'too_big' };
      const bearer = await accessToken();
      const url = `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(account.projectId)}/messages:send`;
      const message = { token, data, android: { priority: highPriority ? 'HIGH' : 'NORMAL', ttl: `${Math.round(ttlSeconds)}s` } };
      const res = await fetchImpl(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${bearer}` },
        body: JSON.stringify({ message }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (res.status === 401) cached = null;
      return classify(res.status, await res.json().catch(() => null), res.headers.get('retry-after'));
    },
  };
}

/** Отправка включается только явно: PUSH_ENABLED=true и читаемый ключ в PUSH_FCM_KEY_FILE. Иначе null — уведомления молчат. */
export function senderFromEnv(env: NodeJS.ProcessEnv = process.env): Sender | null {
  if (env.PUSH_ENABLED !== 'true' || !env.PUSH_FCM_KEY_FILE) return null;
  let text: string;
  try {
    text = readFileSync(env.PUSH_FCM_KEY_FILE, 'utf8');
  } catch {
    return null;
  }
  const account = parseServiceAccount(text);
  return account ? createFcmSender(account) : null;
}
