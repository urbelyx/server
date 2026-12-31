// Опасность видят правила ядра. Помощник (ИИ) молчит, ошибся или уверен, что это вопрос, — заявка об опасности всё равно будет.
import { describe, expect, it } from 'vitest';
import { handle } from '../service/engine.ts';
import { dangerNow } from '../service/hazard.ts';
import { problemKind } from '../service/problem.ts';
import { emptyDraft, emptyState, type DialogState, type Hint, type Resident } from '../service/types.ts';
import { fakePorts } from './fake-ports.ts';

const nobody: Resident = { phone: null, lastAddress: null };
const CODES = ['emergency_phones', 'intercom', 'garbage', 'heating_season', 'water_outage', 'billing', 'documents', 'fallback', 'jeu_contacts'];

const DANGER = [
  'пахнет газом', 'сильный запах газа в подъезде', 'угарный газ, соседи отравились', 'отравились газом', 'человек застрял, помогите', 'ребёнок заперт, кричит',
  'человеку плохо', 'бабушка упала и не встаёт', 'сосед не дышит', 'дым в подъезде', 'пожар в подъезде', 'горит проводка', 'пахнет гарью', 'дым из мусоропровода',
  'горит мусоропровод', 'вода течёт на щиток', 'залило розетки', 'взорвало трубу', 'взорвало стояк', 'взорвалась труба', 'кипяток хлещет из трубы', 'пар валит из подвала', 'хлопок на кухне, баллон', 'застряли в лифте',
  'дверь подъезда не открывается, внутри пожар',
];
const INTENTS: Hint['intent'][] = ['problem', 'question', 'application_status', 'human', 'thanks', 'no_problem', 'other'];
const HINTS: (Hint | null)[] = [null, ...INTENTS.flatMap((intent) =>
  [null, ...CODES].map((reference): Hint => ({ intent, problem: null, hazard: false, reference, confidence: 0.99 })))];

/** Что стало с сообщением: слова в черновике, опасность отмечена. */
async function heard(text: string, hint: Hint | null, state: DialogState = emptyState(), resident: Resident = nobody) {
  const out = await handle(fakePorts(CODES), state, resident, { kind: 'text', text, hint });
  return { problem: out.state.draft?.problem ?? null, hazard: out.state.draft?.hazard ?? null, step: out.state.step };
}

describe('опасность не зависит от помощника (ИИ)', () => {
  it.each(DANGER)('[4-G1] «%s»: помощника нет, он ошибся или уверен, что это вопрос, спасибо или «всё в порядке», а опасность в заявке при любом ответе', async (text) => {
    const lost: string[] = [];
    for (const hint of HINTS) {
      const { problem, hazard } = await heard(text, hint);
      if (problem !== text || hazard !== 'yes') lost.push(`${hint?.intent} / ${hint?.reference}`);
    }
    expect(lost).toEqual([]);
  });

  it('[4-G1] обычные слова помощник по-прежнему понимает: вопрос остаётся вопросом', async () => {
    const hint: Hint = { intent: 'question', problem: null, hazard: false, reference: 'heating_season', confidence: 0.99 };
    expect(await heard('а батареи то включат или нет', hint)).toMatchObject({ problem: null });
  });
});

describe('опасность важнее справки, вопросов и шага разговора', () => {
  it('[4-G2] слова, похожие на справочный вопрос, статус заявки или «всё в порядке»', async () => {
    for (const text of [
      'мусор горит во дворе', 'домофон искрит и дымит', 'где мастер? дым в подъезде', 'когда приедут пожарные? горит щиток', 'куда звонить если пахнет газом?',
      'мои заявки горит щиток', 'срочно! дым', 'свет есть, в подъезде дым', 'кто обслуживает наш дом, дым в подъезде', 'спасибо, но пахнет газом', 'позовите диспетчера, горит щиток',
    ]) expect(await heard(text, null), text).toMatchObject({ problem: text, hazard: 'yes' });
  });

  it('[4-G2] на шаге квартиры, адреса и проверки счёта слова не пропадают и ответом на вопрос не считаются', async () => {
    const draft = { ...emptyDraft(), problem: 'капает кран', kind: 'pipe_leak' as const, house: { houseId: 'h1', text: 'ул. Выдуманная, 15' } };
    for (const step of ['flat', 'phone', 'address', 'hazard', 'confirm', 'house_choice'] as const) {
      expect(await heard('в подъезде пахнет газом', null, { ...emptyState(), step, draft }), step)
        .toMatchObject({ problem: 'капает кран. в подъезде пахнет газом', hazard: 'yes' });
    }
    for (const step of ['acc_phone', 'acc_number', 'acc_amount', 'acc_reading'] as const) {
      expect(await heard('горит щиток', null, { ...emptyState(), step }, { ...nobody, accounts: true, readings: true }), step).toMatchObject({ problem: 'горит щиток', hazard: 'yes' });
    }
  });

  it('[4-G2] без опасности всё по-прежнему: справка, статус, «всё в порядке»', async () => {
    for (const text of ['не работает домофон', 'где мастер?', 'свет уже есть', 'кто обслуживает наш дом']) expect(await heard(text, null), text).toMatchObject({ problem: null });
  });
});

describe('тема «Запах газа» в словах жителя', () => {
  it('[4-G6] отрицание, «устранили» и другие слова с «газ» внутри темой не считаются', () => {
    for (const text of ['газом не пахнет, просто дверь скрипит', 'запаха газа нет, конфорка плохо зажигается', 'Запах газа устранили, дверь скрипит',
      'воняет из магазина на первом этаже', 'из магазина воняет рыбой', 'газон воняет', 'нет газа в квартире']) expect([problemKind(text), dangerNow(text)], text).toEqual([null, null]);
    expect(problemKind('газом не пахнет, течёт кран')).toBe('pipe_leak');
  });

  it('[4-G6] слова стоят свободно, общее правило их не видит, а тема видит: это тоже опасность сейчас', async () => {
    expect(dangerNow('запах какой-то странный, газ')).toBe('gas');
    expect(await heard('запах какой-то странный, газ', null)).toMatchObject({ hazard: 'yes' });
  });
});
