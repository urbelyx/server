// Состав опасности одним отпечатком. Считается из самих записей, а не хранится: забыть его обновить нельзя, и порядок событий в одну
// миллисекунду не важен — у объединённой, разделённой или перенесённой опасности другие обращения, значит, и другой отпечаток.
import { createHash } from 'node:crypto';
import { conflict } from '../../../http/errors.ts';
import type { HeldDanger } from '../repo/dangers.ts';

const print = (what: unknown) => createHash('sha256').update(JSON.stringify(what)).digest('base64url').slice(0, 22);

/** Опасность: вид, время последнего упоминания, обращения и место каждого. Времена — как в базе, до микросекунды. */
export const versionOf = (d: HeldDanger): string => print([
  d.id, d.kind, d.at, d.reports.map((r) => [r.id, r.taskId, r.at, r.said, r.address, r.houseId]).sort((a, b) => (String(a[0]) < String(b[0]) ? -1 : 1)),
]);

/** Всё, что человек видит на карточке сигнала; пусто — опасностей на ней нет. */
export const versionOfAll = (list: HeldDanger[]): string | null => (list.length ? print(list.map(versionOf).sort()) : null);

/** Решение было о прежних опасностях. */
export const stale = () => conflict('Пока вы смотрели сигнал, опасности в нём изменились. Обновите карточку и решите ещё раз', 'new_danger');
