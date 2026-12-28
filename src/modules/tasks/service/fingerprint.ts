// Отпечаток содержимого запроса: по нему ядро отличает честный повтор от другого запроса с тем же ключом операции.
import { createHash } from 'node:crypto';

/**
 * Версия задачи, которую видел человек, — условие, а не содержимое: телефон при повторе после обрыва связи
 * присылает уже новую версию. Время отправки у повтора тоже своё. Из-за них принятый отчёт нельзя объявлять «другим».
 */
const NOT_CONTENT = ['expectedVersion', 'sentAt'];

/** Одинаковая запись для одинаковых данных: порядок полей не важен, поле без значения — то же, что его нет. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    const fields = Object.entries(value).filter(([, v]) => v !== undefined).sort(([a], [b]) => (a < b ? -1 : 1));
    return `{${fields.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

export function fingerprint(body: unknown): string {
  const hash = createHash('sha256');
  if (Buffer.isBuffer(body)) return hash.update(body).digest('hex');
  const content = { ...(body as Record<string, unknown> | null | undefined) };
  for (const field of NOT_CONTENT) delete content[field];
  return hash.update(canonical(content)).digest('hex');
}
