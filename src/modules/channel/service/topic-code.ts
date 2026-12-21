// Код темы для словаря «жалоба из мессенджера → вид работ» (integration.topic_codes, подключение messenger).
// Обычно это код вида неисправности. Течь уточняется по тому, что течёт, — как в словаре звонков учётной системы
// («Течь трубы отопления / ГВС / ХВС / канализации»). Непонятно, что течёт («течёт кран», «течёт стояк»), — код без уточнения:
// вид работ по нему не задан, заявка идёт диспетчеру.
import type { ProblemKind } from './problem.ts';
import { normalize } from './text.ts';

const LEAK_OF: [string, RegExp][] = [
  ['heating', /батар|радиатор|отоплен|(?<![\p{L}])цо(?![\p{L}])/u],
  ['gvs', /горяч|(?<![\p{L}])гвс|полотенцесуш|змеевик/u],
  ['hvs', /холодн|(?<![\p{L}])хвс/u],
  ['sewer', /канализ|унитаз|фанов/u],
];

/** Коды, которые может прислать бот: для загрузки словаря и проверок. */
export const LEAK_TOPICS = LEAK_OF.map(([code]) => `pipe_leak.${code}`);

/** Код темы заявки: вид неисправности, а у течи — с уточнением, если оно одно. */
export function messengerTopic(kind: ProblemKind, problem: string): string {
  if (kind !== 'pipe_leak') return kind;
  const n = normalize(problem);
  const hits = LEAK_OF.filter(([, re]) => re.test(n));
  return hits.length === 1 ? `pipe_leak.${hits[0]![0]}` : kind;
}
