// Ярлыки для разбора домового чата помощником (ИИ). Чья работа — только подсказка диспетчеру.
import { PROBLEM_KINDS, type ProblemKind } from '../problem-words.ts';

export const PROBLEM_LABELS = (Object.keys(PROBLEM_KINDS) as ProblemKind[]).map((code) => ({ code, title: PROBLEM_KINDS[code].title }));

export const ZONES: Record<string, string> = {
  ours: 'Обслуживание дома: трубы, стояки, подвал, крыша, подъезды, проводка и отопление внутри дома',
  waste: 'Вывоз мусора (региональный оператор)',
  intercom: 'Домофон (обслуживающая организация)',
  capital_repair: 'Капитальный ремонт (фонд)',
  water_utility: 'Водоканал: сети вне дома',
  gas_service: 'Газовая служба',
  power_grid: 'Электросети: отключение вне дома, вся улица',
  city: 'Город: дороги, уличное освещение, благоустройство',
  unclear: 'Неясно',
};

/** Проблемы на весь дом: две темы с таким видом в одном чате — это одна проблема. Течь или дверь могут быть в разных местах. */
export const HOUSE_WIDE = new Set<string>(['no_water', 'no_hot_water', 'no_heating', 'no_electricity', 'gas', 'explosion']);
/** Опасны всегда, даже если помощник не отметил. */
export const ALWAYS_HAZARD = new Set<string>(['gas', 'explosion']);
