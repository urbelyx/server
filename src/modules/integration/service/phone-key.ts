/**
 * Ключ телефона для сверки: последние 10 цифр (у российских номеров 8… и +7… совпадут).
 * Короткие (городские без кода) ключа не дают — по ним личность не подтверждаем.
 */
export function phoneKey(raw: string | null | undefined): string | null {
  const digits = (raw ?? '').replace(/\D/g, '');
  return digits.length >= 10 ? digits.slice(-10) : null;
}
