// Слова отключения в записи оператора и в словах жителя. Сомнение — в пользу обычной заявки: её точно увидят.
import type { Resource } from '../repo/outages.ts';
import { onlyMissing } from './missing.ts';
import { allKnown, asksWhen, courtesy, plain } from './known.ts';

const NAMED: [Resource, RegExp][] = [
  ['hot_water', /горяч\p{L}* вод|вод\p{L}* горяч| гвс | горяч\p{L}* (?:тоже |также )?(?:нет|(?:и )?холодн)|(?:нет|без) (?:холодн\p{L}* (?:и )?)?горяч/u],
  ['cold_water', /холодн\p{L}* вод|вод\p{L}* холодн| хвс | холодн\p{L}* (?:и )?горяч|горяч\p{L}* (?:и )?холодн/u],
  ['heating', /отоплен|теплоснаб|батаре|радиатор| цо /u],
  ['electricity', /электроэнерг|электроснаб|эл энерг|электричеств| свет\p{L}{0,2} /u],
  ['gas', /газоснаб| газа? /u],
];
/** Ресурса нет совсем. «Слабый напор», «еле тёплые» — уже другая неисправность. */
const LACK = / нет | нету | отсутств| без (?:холодн\p{L}* |горяч\p{L}* )?(?:вод|свет|отоплен|тепла|газ|электр)| отключ(?:или|ен|ена|ено|ены) | пропал| не (?:подают|поступа|подает|идет|бежит|дали|включ|дают|греют|греет)|(?:батаре|радиатор)\p{L}* (?:совсем )?(?:холодн|ледян)|холодн\p{L}* (?:батаре|радиатор)/u;
const OWN_FAULT = /теч[ьеи]|течет|текут|протеч|подтек|капает|прорв|прорыв|порыв|лопн|сорва|засор|забил| кран|смесител|вентил|залив|залил|затоп|топит|хлещет|искр|автомат| пробк|щит(?:ок|ка|ке|овая)? |счетчик|розетк|проводк|замык|полотенцесуш|стояк|воздух в|развоздуш|(?<!не )бежит|фонтан(?:ом|ы)? | луж[аиу]|гудит|сломал|сломан|мокр|одн(?:а|ой|у) (?:батаре|комнат|квартир)|в (?:одной|моей|нашей) (?:комнат|квартир)/u;
const ONLY_HERE = /только (?:у (?:нас|меня|нее|него|них)|в (?:кв|квартир|одной|нашей|моей|подъезд|нашем))|у (?:всех |остальных )?сосед\p{L}* (?:все )?(?:есть|ид[её]т|горит|тепл|нормальн|в порядке)|(?:у (?:всех |остальных |других )?(?:сосед\p{L}*|всех|остальных|других)|(?:в|у) (?:\p{L}+|\d+) (?:кв|квартир\p{L}*|подъезд\p{L}*|дом\p{L}*)) (?:(?!нет |нету |тоже |также |не )\p{L}+ ){0,3}(?:есть|идет|дают|горит|работает) |в (?:других|соседних) (?:квартир|подъезд)\p{L}* (?:есть|горит|тепл)/u;
const WHOLE = /(?:во|по) вс[её]му? дом|весь дом|всего дома|у (?:всех|соседей|сосед\p{L}*) (?:тоже|также)? ?(?:нет|нету|холодн)|тоже нет у сосед|ни у кого/u;

/** Признаки самостоятельной неисправности: поломка или «только у нас». */
export const ownFault = (text: string | null | undefined): boolean => OWN_FAULT.test(plain(text)) || ONLY_HERE.test(plain(text));
export const saysWholeHouse = (text: string | null | undefined): boolean => WHOLE.test(plain(text));

/** Что сказано о ресурсе: без догадок о том, действует ли отключение. */
export interface Complaint {
  /** Поломка или «только у нас». */
  own: boolean;
  /** Ресурса нет совсем, а не «слабый напор». */
  lack: boolean;
  /** Названные ресурсы; пусто — из слов не понять. */
  resources: Resource[];
  /** Просто «нет воды»: считаем холодной, но речь может быть и о горячей. */
  anyWater: boolean;
  /** Понятны все слова: сказано только о ресурсе, каждый названный распознан, и о каждом сказано, что его нет. */
  known: boolean;
  /** Ресурс, который называет вид работ, а в тексте его нет: слова расходятся. */
  otherwise: Resource[];
}

const named = (s: string) => NAMED.filter(([, re]) => re.test(s)).map(([r]) => r);

/** Ресурс берётся из текста; не назван — из темы (первой, где он есть), если она называет один. */
export function complaintOf(c: { topics: (string | null | undefined)[]; text: string | null | undefined; place?: string | null }): Complaint {
  const said = plain(c.text);
  const topics = c.topics.map(plain);
  const all = topics.join('') + said;
  const own = OWN_FAULT.test(all) || ONLY_HERE.test(all);
  const lack = LACK.test(said) || (!said.trim() && topics.some((t) => LACK.test(t)));
  let resources = named(said);
  const water = / вод[аыу] /u;
  const plainWater = (s: string, list: Resource[]) => water.test(s) && !list.includes('cold_water') && !list.includes('hot_water');
  let anyWater = plainWater(said, resources);
  if (!resources.length && !anyWater) {
    const inTopic = topics.map(named).find((l) => l.length) ?? [];
    resources = inTopic.length === 1 ? inTopic : [];
    anyWater = !inTopic.length && topics.some((t) => water.test(t));
  }
  const list: Resource[] = anyWater ? [...resources, 'cold_water'] : resources;
  const otherwise = list.length ? named(topics[0] ?? '').filter((r) => !list.includes(r)) : [];
  // «Нет холодной воды, и горячей» — вторая вода упомянута, но в жалобу не попала: слова поняты не до конца.
  const missed = (/горяч/u.test(said) && !list.includes('hot_water')) || (/холодн/u.test(said) && !list.includes('cold_water') && !list.includes('heating'));
  return { own, lack, resources: list, anyWater, known: !missed && allKnown(c.text, c.place) && onlyMissing(c.text), otherwise };
}

/** Что житель дописал к заявке, глазами отключения. Пусто — ничего не меняет. Хранится в журнале вместо самих слов. */
export interface Addition {
  own?: boolean;
  resources?: Resource[];
  /** Просто «вода»: холодная или горячая, не сказано. */
  water?: boolean;
  /** Из слов не понять, в чём дело, или прислано фото либо просьба позвонить: читает человек. */
  unclear?: boolean;
}

/** Вежливость и повтор той же жалобы связь с отключением не меняют; всё непонятное — в сторону решения человека. */
export function additionOf(text: string, more: boolean, place?: string | null): Addition {
  const said = text.trim();
  if (!said || courtesy(said)) return more ? { unclear: true } : {};
  const c = complaintOf({ topics: [], text: said, place });
  const resources = c.anyWater ? c.resources.filter((r) => r !== 'cold_water') : c.resources;
  const clear = c.known && c.resources.length > 0 && (c.lack || asksWhen(said));
  return {
    ...(c.own ? { own: true } : {}), ...(resources.length ? { resources } : {}), ...(c.anyWater ? { water: true } : {}),
    ...(more || !clear ? { unclear: true } : {}),
  };
}

/** Всё дописанное вместе. */
export function sumOf(list: Addition[]): Addition {
  return {
    own: list.some((a) => a.own), resources: [...new Set(list.flatMap((a) => a.resources ?? []))],
    water: list.some((a) => a.water), unclear: list.some((a) => a.unclear),
  };
}

/** Жалоба «нет ресурса» в звонке внешней системы: какие ресурсы названы. null — не жалоба на отсутствие, своя неисправность или ресурс неясен. */
export function callComplaint(c: { topic: string; workType?: string | null; hint?: string | null; text: string | null }): Resource[] | null {
  const r = complaintOf({ topics: [c.workType, c.topic], text: [c.hint, c.text].filter(Boolean).join(' ') });
  return r.own || !r.lack || !r.resources.length ? null : r.resources;
}

const PLANNED = /планов\p{L}* (?:\p{L}+ ){0,3}(?:отключ|работ|ремонт|останов|прекращ|обслуж)|(?:отключ|прекращ|останов)\p{L}* (?:\p{L}+ ){0,6}(?:планов|(?:в связи|из за) (?:с )?(?:\p{L}+ )?(?:работ|ремонт|замен))| ппр /u;
/** Жалоба жителя рядом с плановыми работами: её терять нельзя, она остаётся заявкой. */
const COMPLAINT = / нет | нету | без вод| без свет| не (?:включ|дали|дают|подают|подключ|восстанов)|когда|почему|жалоб|жалу|прос(?:ит|ят|ьб)|до сих пор|после (?:планов|ппр|работ|отключ|ремонт)/u;

/** Сообщение о плановом отключении или работах, а не жалоба: из него делается черновик, а не заявка. */
export function isPlannedNotice(topic: string, text: string | null): boolean {
  const said = plain(text);
  const all = ` ${plain(topic)} ${said} `.replace(/ +/g, ' ');
  return PLANNED.test(all) && !COMPLAINT.test(said) && !ownFault(said);
}
