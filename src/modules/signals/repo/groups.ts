// Заявки с живыми сигналами собрали в группу обращений дома или группу распустили. Сигнал идёт за своей заявкой:
// иначе тревога, которую уже ведут, началась бы заново — с первой ступени и без того, кто её принял.
import type { Queryable } from '../../../db/pool.ts';

interface Live {
  id: string;
  subject: string;
  taken: boolean;
  step: number;
  nextAt: Date;
}

const further = (a: Live, b: Live): number => Number(b.taken) - Number(a.taken) || b.step - a.step || a.nextAt.getTime() - b.nextAt.getTime();

/**
 * Дальше у этих заявок один сигнал — группы или последней оставшейся заявки (to). Своего у неё нет — она продолжает самый продвинутый
 * из прежних: кто его принял, тот и ведёт. Свой есть — остаётся он, но подъём идёт не позже, чем шёл бы без объединения.
 * Остальные закроет проверка причин: их заявки теперь в группе.
 */
export async function continueEmergency(db: Queryable, from: string[], to: string): Promise<void> {
  const { rows } = await db.query<Live>(
    `select id, subject_id as subject, accepted_by is not null as taken, step, next_at as "nextAt" from core.signals
     where kind = 'emergency' and ended_at is null and subject_id = any($1::uuid[]) order by id for update`, [[...from, to]]);
  const own = rows.find((s) => s.subject === to);
  const lead = rows.filter((s) => s !== own && !(own && s.taken)).sort(further)[0];
  if (!lead) return;
  if (!own) await db.query(`update core.signals set subject_id = $2 where id = $1`, [lead.id, to]);
  else if (!own.taken && further(lead, own) < 0) {
    await db.query(`update core.signals set step = $2, next_at = $3 where id = $1`, [own.id, lead.step, lead.nextAt.toISOString()]);
  }
}
