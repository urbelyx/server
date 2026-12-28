// Записи журнала об объекте, чей номер (uuid) берётся из самого запроса.

/**
 * Сравнивать «object_id = t.id::text» напрямую нельзя. Таблицы закрыты правилом строк (RLS), а перевод uuid в текст база не считает
 * безопасным и не пускает в указатель journal_object: на каждую строку читается весь журнал. При 300 тысячах записей список
 * сигналов с 40 авариями открывался полминуты. Здесь номер становится текстом в своём подзапросе; offset 0 не даёт его раскрыть.
 */
export const journalOf = (type: 'task' | 'signal' | 'person', id: string): string =>
  `(select z.* from (select ${id}::text as id offset 0) n join audit.journal z on z.object_type = '${type}' and z.object_id = n.id)`;
