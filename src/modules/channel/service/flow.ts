// Что спросить дальше: только недостающее. Порядок: что случилось → адрес → квартира → телефон → опасность → проверка.
import { isCalm } from './hours.ts';
import { COMMON_PLACE } from './address.ts';
import { asksHazard } from './problem.ts';
import { B, btn, confirmCard, reply, T } from './replies.ts';
import { normalize } from './text.ts';
import type { DialogState, Draft, Reply, Resident, Step } from './types.ts';

const COMMON_KINDS = new Set(['stairway_light', 'garbage_chute', 'lift_failure', 'intercom_door', 'roof_leak']);

function needsFlat(d: Draft): boolean {
  if (d.flat || d.common) return false;
  if (d.kind && COMMON_KINDS.has(d.kind)) return false;
  return !COMMON_PLACE.test(normalize(d.problem ?? ''));
}

function askAddress(resident: Resident): Reply {
  const r = reply('Напишите адрес: улицу и номер дома, например «Ленина 15 кв 7».');
  if (resident.lastAddress) r.buttons.push([btn(`Тот же адрес: ${resident.lastAddress.text}`.slice(0, 64), 'addr:last')]);
  r.buttons.push([B.drop]);
  return r;
}

function askHouse(d: Draft): Reply {
  const rows = d.options.slice(0, 5).map((h) => [btn(h.text.slice(0, 64), `addr:${h.houseId}`)]);
  return reply(T.pickHouse, ...rows, [B.drop]);
}

function pending(d: Draft, resident: Resident): [Step, Reply] {
  if (!d.problem) return ['problem', T.askProblem];
  if (!d.house && d.options.length > 1) return ['house_choice', askHouse(d)];
  if (!d.house) return ['address', askAddress(resident)];
  // Чужой дом: квартира и телефон для контактов не нужны, но про опасность спросить обязаны.
  if (d.house.partner && isCalm(d)) return !d.hazard && asksHazard(d.kind) ? ['hazard', T.askHazard] : ['confirm', confirmCard(d)];
  if (needsFlat(d)) return ['flat', T.askFlat];
  if (!d.phone && !d.noPhone) return ['phone', T.askPhone];
  if (!d.hazard && asksHazard(d.kind)) return ['hazard', T.askHazard];
  return ['confirm', confirmCard(d)];
}

/** Следующий шаг черновика. Телефон жителя, известный по прошлым заявкам, подставляется сам. */
export function advance(state: DialogState, resident: Resident, before: Reply[] = []): { state: DialogState; replies: Reply[] } {
  const d = state.draft!;
  if (!d.phone && resident.phone) d.phone = resident.phone;
  const [step, ask] = pending(d, resident);
  return { state: { ...state, step }, replies: [...before, ask] };
}
