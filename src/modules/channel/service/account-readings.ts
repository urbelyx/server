// «Передать показания» в боте: только по приборам на подтверждённых счетах и только при галочке файла показаний.
// Житель сразу видит, принято ли показание и почему нет. Сами в учётную систему не пишем — файл собирает сотрудник.
import type { SubmitResult } from '../../readings/index.ts';
import { B, btn, menu, reply } from './replies.ts';
import type { DialogState, Outcome, Ports, Reply, Resident } from './types.ts';

export const RD = { open: btn('Передать показания', 'acc:rd'), more: btn('Передать ещё', 'acc:rd') };

const day = (iso: string) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}`;
const num = (v: string) => v.replace('.', ',');

const WHY: Record<string, (r: Extract<SubmitResult, { kind: 'done' }>) => string> = {
  less_than_previous: (r) => `Показание меньше прошлого (${num(r.previous!.value)} от ${day(r.previous!.readOn)}). Проверьте цифры и напишите ещё раз.`,
  too_long: (r) => `В показании больше цифр до запятой, чем на счётчике (${r.digits}). Проверьте и напишите ещё раз.`,
  verification_overdue: () => 'Срок поверки счётчика прошёл — по нему показания не принимаются. Обратитесь в организацию.',
  inactive: () => 'Счётчик не числится действующим у организации. Обратитесь в абонентский отдел.',
  multi_tariff: () => 'Показания многотарифного счётчика пока принимаются только в абонентском отделе.',
  no_previous: () => 'Прошлых показаний у организации нет — сотрудник проверит его.',
  jump: () => 'Расход намного больше обычного — сотрудник проверит показание.',
};

export async function onReadingButton(ports: Ports, state: DialogState, resident: Resident, action: string): Promise<Outcome> {
  if (!resident.readings) return { state, replies: [menu(Boolean(state.draft), resident.accounts)] };
  const meters = await ports.readingMeters();
  if (action === 'acc:rd') {
    if (meters.length === 0) return { state, replies: [reply('На ваших подтверждённых счетах нет действующих счётчиков.', [B.menu])] };
    return { state, replies: [reply('По какому счётчику?', ...meters.map((m) => [btn(m.label, `acc:rd:${m.id}`)]), [B.menu])] };
  }
  const m = meters.find((x) => `acc:rd:${x.id}` === action);
  if (!m) return { state, replies: [reply('Этого счётчика больше нет в списке. Выберите ещё раз.', [RD.open], [B.menu])] };
  return {
    state: { ...state, step: 'acc_reading', rd: { meterId: m.id, label: m.label } },
    replies: [reply(`Напишите показание счётчика «${m.label}» — все цифры до запятой и, если есть, после. Например: 125,25.`, [B.menu])],
  };
}

function resultReply(r: SubmitResult, label: string): Reply {
  if (r.kind === 'bad_value') return reply('Напишите показание цифрами, например 125,25.', [B.menu]);
  if (r.kind === 'no_meter') return reply('Этот счётчик больше не на вашем подтверждённом счёте.', [B.menu]);
  if (r.kind === 'too_many') return reply('Слишком много показаний за сутки. Попробуйте завтра.', [B.menu]);
  if (r.status === 'rejected') return reply(`Показание не принято. ${WHY[r.problem]!(r)}`, [RD.open], [B.menu]);
  const head = `Показание ${num(r.value)} по счётчику «${label}» записано.`;
  const tail = 'Его передадут в учётную систему сотрудники организации.';
  return reply([head, r.problem ? WHY[r.problem]!(r) : null, tail].filter(Boolean).join(' '), [RD.more], [B.menu]);
}

export async function onReadingText(ports: Ports, state: DialogState, text: string): Promise<Outcome> {
  if (!state.rd) return { state: { ...state, step: 'idle' }, replies: [menu(Boolean(state.draft), true)] };
  const r = await ports.readingSubmit(state.rd.meterId, text);
  const again = r.kind === 'bad_value' || (r.kind === 'done' && r.status === 'rejected' && r.problem !== 'verification_overdue'
    && r.problem !== 'inactive' && r.problem !== 'multi_tariff');
  const next: DialogState = again ? state : { ...state, step: 'idle', rd: undefined };
  return { state: next, replies: [resultReply(r, state.rd.label)] };
}
