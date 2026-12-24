/**
 * Почему не вышло: вид ошибки, её код, ограничение базы и место в программе.
 * Самого текста ошибки здесь нет намеренно: база вписывает в него значения, а телефоны, адреса и имена в журналы попадать не должны.
 */
export function whyFailed(err: unknown): string {
  const e = (err ?? {}) as { name?: string; code?: unknown; constraint?: string; stack?: string };
  const places = String(e.stack ?? '').split('\n').filter((line) => /^\s+at /.test(line) && !/node:|node_modules/.test(line));
  return [e.name ?? 'неизвестная ошибка', e.code, e.constraint, ...places.slice(0, 3).map((line) => line.trim())].filter(Boolean).join('; ');
}
