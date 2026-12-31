// Кому в журнале видна причина отсутствия. Подключают при запуске ядра (src/jobs/absence-reasons.ts): службы уже пишут в журнал,
// обратной ссылки быть не должно. Не подключили — причину не видит никто.
import type { PoolClient } from 'pg';
import type { Principal } from '../../rights/index.ts';
import type { JournalItem } from '../repo/page.ts';

type SeenFor = (db: PoolClient, me: Principal, personIds: string[]) => Promise<(personId: string) => boolean>;
let seenFor: SeenFor = async () => () => false;
export function connectAbsenceReasons(fn: SeenFor): void {
  seenFor = fn;
}

const personOf = (i: JournalItem) => String(i.details.personId ?? '');

export async function hideReasons(db: PoolClient, me: Principal, items: JournalItem[]): Promise<JournalItem[]> {
  const about = items.filter((i) => i.objectType === 'absence');
  if (about.length === 0) return items;
  const seen = await seenFor(db, me, about.map(personOf).filter(Boolean));
  return items.map((i) => {
    if (i.objectType !== 'absence' || seen(personOf(i))) return i;
    const details = { ...i.details };
    delete details.kind;
    return { ...i, details };
  });
}
