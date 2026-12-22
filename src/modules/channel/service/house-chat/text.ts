// Обезличивание сообщений домового чата. Строже личного диалога: в чате номер квартиры пишут просто числом («в 45 тоже нет»).
import { prepareForAssistant } from '../privacy.ts';
import { normalize } from '../text.ts';

export const MESSAGE_LIMIT = 400;
export const SUMMARY_LIMIT = 140;

const AGREE_WORDS = new Set(('и у нас меня нам мне тоже также аналогично та же то самое такая такое проблема беда история плюс поддерживаю присоединяюсь '
  + 'согласен согласна подтверждаю да нет есть еще в подъезде').split(' '));
const AGREE_CORE = /(?:^| )(?:тоже|также|аналогично|плюс|поддерживаю|присоединяюсь|подтверждаю|согласна?|согласен|самое|та же)(?: |$)/u;

/** «+», «тоже», «и у нас то же самое»: голос за проблему, о которой уже пишут. Личного в таких словах быть не может. */
export function agreement(text: string): string | null {
  if (/^\s*\+{1,5}\s*1?\s*$/u.test(text)) return '+';
  const n = normalize(text);
  const words = n.split(' ');
  if (words.length > 8 || !AGREE_CORE.test(n) || !words.every((w) => AGREE_WORDS.has(w))) return null;
  return n;
}

const PLAIN_UNITS = /^\s*(?:-?\s*(?:й|ый|ой|ом|м|го|е|ем)\s+)?(?:подъезд|подьезд|этаж|час|мин|градус|°|дн|сут|раз|утра|вечера|ночи)/iu;

/** Число без пояснения — скорее всего квартира. Подъезд, этаж, градусы и время («с 9 до 17») остаются. */
const bareNumbers = (text: string) =>
  text.replace(/(?<![\d:.,/-])\d{1,4}(?![\d:/])/gu, (d, at: number, all: string) => {
    const hour = Number(d) <= 24 && /(?<!\p{L})(?:с|со|до|после|к)\s+$/iu.test(all.slice(0, at));
    return hour || PLAIN_UNITS.test(all.slice(at + d.length)) ? d : '[номер]';
  });

function clean(text: string, streets: string[], limit: number): string | null {
  const masked = bareNumbers(text.replace(/((?:подъезд|подьезд|этаж)[а-яё]*\s*№?\s*)(\d{1,2})(?!\d)/giu, (_m, w: string, d: string) => `${d} ${w.trim()} `));
  const p = prepareForAssistant(masked, streets, limit);
  return p.ok ? p.text : null;
}

/** Текст, который можно хранить до разбора и отдать помощнику, или null. */
export function prepareMessage(text: string, streets: string[]): string | null {
  const t = text.trim();
  if (!t || t.startsWith('/')) return null;
  return agreement(t) ?? clean(t.slice(0, MESSAGE_LIMIT * 2), streets, MESSAGE_LIMIT);
}

/** Суть темы от помощника проходит ту же проверку: имени и квартиры в ней быть не должно. */
export function prepareSummary(text: string, streets: string[]): string | null {
  return clean(text.replace(/\s+/gu, ' ').trim(), streets, SUMMARY_LIMIT);
}
