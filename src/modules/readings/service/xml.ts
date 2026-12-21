// Файл показаний для «Обмена с Android» учётной системы (подкачка IN\X_ддммгггг_*.xml).
// Разбор обработчика учётной системы: корень <emulator>; <counters row_id digit comment markers> — все атрибуты
// обязательны; <cnt_values parent cr_value cr_date type> — тоже. Прибор ищется только по row_id.
// Прибор без cnt_values записывается нулём, из нескольких cnt_values пишется последний — поэтому строго
// по одному cnt_values на прибор и только однотарифные приборы.
// НЕ ПРОВЕРЕНО на копии базы: вложенность cnt_values, формат cr_date (дд.мм.гггг), значение type (ставим тариф 0).
// Поэтому файл только скачивает сотрудник и сам проверяет на копии базы. Только латиница и цифры — кодировка не важна.

export interface ExportRow {
  meterExternalId: string;
  digits: number;
  value: string;
  /** Дата показания, гггг-мм-дд. */
  readOn: string;
}

const SAFE = /^[0-9A-Za-z_-]{1,40}$/;
const day = (iso: string) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}`;

export function buildXml(rows: ExportRow[]): string {
  const lines = ['<?xml version="1.0" encoding="windows-1251"?>', '<emulator>'];
  for (const r of rows) {
    if (!SAFE.test(r.meterExternalId)) throw new Error('row_id прибора не годится для файла');
    if (!/^\d{1,12}(\.\d{1,3})?$/.test(r.value)) throw new Error('показание не годится для файла');
    lines.push(`  <counters row_id="${r.meterExternalId}" digit="${r.digits}" comment="" markers="">`);
    lines.push(`    <cnt_values parent="${r.meterExternalId}" cr_value="${r.value}" cr_date="${day(r.readOn)}" type="0"/>`);
    lines.push('  </counters>');
  }
  lines.push('</emulator>', '');
  return lines.join('\r\n');
}

/** X_ддммгггг_N.xml */
export const fileName = (isoDay: string, seq: number) => `X_${isoDay.slice(8, 10)}${isoDay.slice(5, 7)}${isoDay.slice(0, 4)}_${seq}.xml`;
