// Домовые чаты без базы: обезличивание, сведение ответа помощника в темы, пороги, разбор по правилам. Данные выдуманные.
import { describe, expect, it } from 'vitest';
import { checkResult } from '../service/house-chat/batches.ts';
import { decide, fold, type BatchResult, type TopicState } from '../service/house-chat/fold.ts';
import { rulesResult } from '../service/house-chat/rules.ts';
import { agreement, prepareMessage, prepareSummary } from '../service/house-chat/text.ts';

const NOW = Date.parse('2026-12-22T10:00:00Z');
const MIN = 60_000;
const cfg = { houseChatReporters: 3, houseChatHazardReporters: 2, houseChatWindowMinutes: 120, houseChatDailyTasks: 3 };
type Topic = BatchResult['topics'][number];
const topic = (ref: string, over: Partial<Topic> = {}): Topic =>
  ({ ref, problem: 'no_water', summary: 'Нет воды', present: true, resolved: false, hazard: false, zone: 'ours', confidence: 0.9, ...over });
const say = (n: number, ref: string | null, kind: BatchResult['messages'][number]['kind'] = 'complaint') => ({ n, kind, topic: ref });
const from = (...keys: string[]) => keys.map((key, i) => ({ n: i + 1, key, at: NOW - MIN }));
const old = (over: Partial<TopicState> = {}): TopicState => ({
  id: 't1', problem: 'no_water', summary: 'Нет воды', zone: 'ours', hazard: false, confidence: 0.9, status: 'open', statusAt: NOW - 60 * MIN, reason: null,
  reporters: [{ key: 'a', at: NOW - 30 * MIN }], firstAt: NOW - 30 * MIN, lastAt: NOW - 30 * MIN, taskId: null, present: true, ...over,
});

describe('обезличивание сообщений чата', () => {
  it('голый номер квартиры, телефон и имя убираются; подъезд, этаж и время остаются', () => {
    expect(prepareMessage('в 45 тоже нет воды', [])).toBe('в [номер] тоже нет воды');
    const t = prepareMessage('Марина из 112, звоните 89001234567, во 2 подъезде на 5 этаже с 10:30 течёт', [])!;
    for (const bad of ['112', '8900']) expect(t).not.toContain(bad);
    for (const good of ['2 подъезд', '5 этаж', '10:30', 'течёт']) expect(t).toContain(good);
    expect(prepareMessage('Завтра с 9 до 17 отключат воду, просил 45', [])).toBe('Завтра с 9 до 17 отключат воду, просил [номер]');
    expect(prepareMessage('подъезд 3, этаж 4 — потоп', [])).toMatch(/3 подъезд.*4 этаж/u);
  });
  it('короткое согласие сохраняется, команды и пустое — нет', () => {
    for (const s of ['+', '++', 'тоже', 'И у нас то же самое!', 'у нас тоже нет']) expect(agreement(s), s).not.toBeNull();
    for (const s of ['тоже Иванова', 'у нас', 'да', 'привет']) expect(agreement(s), s).toBeNull();
    expect(prepareMessage('/start', [])).toBeNull();
    expect(prepareMessage('👍', [])).toBeNull();
  });
  it('суть темы от помощника проверяется так же', () => {
    expect(prepareSummary('Течь у Петрова Ивана Сергеевича в кв. 12', [])).not.toMatch(/Иван|12/u);
  });
});

describe('темы и пороги', () => {
  const verdict = (t: TopicState, today = 0) => decide(t, cfg, today, NOW);
  it('трое разных — задача; один человек трижды — нет', () => {
    const three = fold(new Map(), from('a', 'b', 'c'), { topics: [topic('new1')], messages: [say(1, 'new1'), say(2, 'new1'), say(3, 'new1')] }, NOW);
    expect(three).toHaveLength(1);
    expect(verdict(three[0]!)).toBe('create');
    const [flood] = fold(new Map(), from('a', 'a', 'a'), { topics: [topic('new1')], messages: [say(1, 'new1'), say(2, 'new1'), say(3, 'new1')] }, NOW);
    expect(flood!.reporters).toHaveLength(1);
    expect(verdict(flood!)).toBe('few_reporters');
  });
  it('двое — только если опасно; газ опасен, даже если помощник не отметил', () => {
    const two = (over: Partial<Topic>) => fold(new Map(), from('a', 'b'), { topics: [topic('new1', over)], messages: [say(1, 'new1'), say(2, 'new1')] }, NOW)[0]!;
    expect(verdict(two({}))).toBe('few_reporters');
    expect(verdict(two({ hazard: true }))).toBe('create');
    expect(verdict(two({ problem: 'gas' }))).toBe('create');
  });
  it('вопросы, реклама и прошлое жителей не прибавляют и тему не создают', () => {
    expect(fold(new Map(), from('a', 'b', 'c'), { topics: [topic('new1')], messages: [say(1, 'new1', 'question'), say(2, 'new1', 'advert'), say(3, 'new1', 'past')] }, NOW)).toEqual([]);
  });
  it('старые сообщения за окном не считаются', () => {
    const t = old({ reporters: [{ key: 'a', at: NOW - 130 * MIN }, { key: 'b', at: NOW - 10 * MIN }, { key: 'c', at: NOW }] });
    expect(verdict(t)).toBe('few_reporters');
  });
  it('неуверенный ответ, «сейчас нет», суточный предел; опасному предел вдвое больше', () => {
    const t = old({ reporters: ['a', 'b', 'c'].map((key) => ({ key, at: NOW })) });
    expect(verdict({ ...t, confidence: 0.6 })).toBe('low_confidence');
    expect(verdict({ ...t, present: false })).toBe('not_present');
    expect(verdict(t, 3)).toBe('daily_limit');
    expect(verdict({ ...t, hazard: true }, 3)).toBe('create');
    expect(verdict({ ...t, hazard: true }, 6)).toBe('daily_limit');
  });
  it('решено — задача не нужна; сломалось снова — жители считаются заново', () => {
    const [done] = fold(new Map([['T1', old({ reporters: ['a', 'b'].map((key) => ({ key, at: NOW - 5 * MIN })) })]]), from('c'),
      { topics: [topic('T1', { present: false, resolved: true })], messages: [say(1, 'T1', 'resolved')] }, NOW);
    expect(done!.status).toBe('resolved');
    const [again] = fold(new Map([['T1', { ...done!, statusAt: NOW - 2 * MIN }]]), from('d'), { topics: [topic('T1')], messages: [say(1, 'T1')] }, NOW);
    expect(again).toMatchObject({ status: 'open', reporters: [{ key: 'd' }] });
  });
  it('«новая» тема на весь дом сливается с прежней; течь — нет; законченная начинается заново', () => {
    const known = new Map([['T1', old()]]);
    expect(fold(known, from('b'), { topics: [topic('new1')], messages: [say(1, 'new1')] }, NOW)).toMatchObject([{ id: 't1', reporters: [{ key: 'a' }, { key: 'b' }] }]);
    const leak = new Map([['T1', old({ problem: 'pipe_leak' })]]);
    expect(fold(leak, from('b'), { topics: [topic('new1', { problem: 'pipe_leak' })], messages: [say(1, 'new1')] }, NOW)[0]!.id).toBeNull();
    const closed = new Map([['T1', old({ status: 'closed' })]]);
    expect(fold(closed, from('b'), { topics: [topic('T1')], messages: [say(1, 'T1')] }, NOW)).toMatchObject([{ id: null, reporters: [{ key: 'b' }] }]);
  });
});

describe('проверка ответа помощника', () => {
  const known = new Map([['T1', old()]]);
  it('чужие и повторные ссылки — отказ; незнакомые ярлыки — «не определено»', () => {
    const ok = { messages: [say(1, 'T1')], topics: [{ ...topic('T1'), problem: 'dragon', zone: 'moon' }] };
    expect(checkResult(ok, 1, known)!.topics[0]).toMatchObject({ problem: null, zone: 'unclear' });
    expect(checkResult({ messages: [say(2, 'T1')], topics: [] }, 1, known)).toBeNull();
    expect(checkResult({ messages: [say(1, 'T2')], topics: [] }, 1, known)).toBeNull();
    expect(checkResult({ messages: [say(1, 'T1'), say(1, 'T1')], topics: [] }, 1, known)).toBeNull();
    expect(checkResult({ messages: [say(1, 'T1'), say(1, null, 'other')], topics: [] }, 1, known)).toBeNull();
    expect(checkResult({ messages: [], topics: [topic('T1'), topic('T1')] }, 1, known)).toBeNull();
  });
  it('две поломки в одном сообщении: житель засчитан в обе темы, но в каждую один раз', () => {
    const lift = topic('new2', { problem: 'lift_failure', summary: 'Лифт стоит' });
    const r = checkResult({ messages: [say(1, 'new1'), say(2, 'new2'), say(3, 'new1'), say(3, 'new2')], topics: [topic('new1'), lift] }, 3, new Map())!;
    expect(fold(new Map(), from('а', 'б', 'в'), r, NOW).map((t) => [t.problem, t.reporters.map((x) => x.key)])).toEqual([['no_water', ['а', 'в']], ['lift_failure', ['б', 'в']]]);
  });
});

describe('разбор по правилам, если ИИ не ответил', () => {
  const run = (...texts: string[]) => rulesResult(texts.map((text, i) => ({ n: i + 1, text })), new Map());
  it('жалобы и согласие — одна тема; вопрос, объявление и «вода есть» — нет', () => {
    const r = run('нет воды в доме', 'тоже', '+', 'когда дадут воду?', 'Уважаемые жильцы, завтра будет отключение воды', 'вода уже есть');
    expect(r.topics).toMatchObject([{ ref: 'new1', problem: 'no_water' }]);
    expect(r.messages.map((m) => m.kind)).toEqual(['complaint', 'complaint', 'complaint', 'other', 'other', 'other']);
  });
  it('запах газа — опасность; болтовня — ничего', () => {
    expect(run('в подъезде пахнет газом').topics).toMatchObject([{ problem: 'gas', hazard: true }]);
    expect(run('вроде газом пахнет?', 'газом не пахнет, проверили').topics).toMatchObject([{ problem: 'gas' }]);
    expect(run('газом не пахнет, проверили').topics).toEqual([]);
    expect(run('всем привет, продам коляску', 'с новым годом!').topics).toEqual([]);
  });
  it('взорвало и прорвало трубу — одна опасная тема, двух жителей хватает на задачу', () => {
    const r = run('взорвало стояк', 'прорвало трубу в подъезде');
    expect(r).toMatchObject({ topics: [{ problem: 'pipe_leak', hazard: true }], messages: [{ kind: 'hazard' }, { kind: 'hazard' }] });
    expect(decide(fold(new Map(), from('a', 'b'), r, NOW)[0]!, cfg, 0, NOW)).toBe('create');
  });
  it('«не греет отопление» и «мокнет потолок» — жалобы, не опасность', () => {
    const r = run('не греет отопление', 'мокнет потолок');
    expect(r.messages.map((m) => m.kind)).toEqual(['complaint', 'complaint']);
    expect(r.topics).toMatchObject([{ problem: 'no_heating', hazard: false }, { problem: 'roof_leak', hazard: false }]);
  });
  it('давний прорыв, шутка и починенное — ничего; рядом с давним новое — жалоба', () => {
    expect(run('год назад прорвало трубу', 'трубу взорвало год назад', 'кран взорвал мозг', 'взорвало трубу, уже починили').topics).toEqual([]);
    expect(run('год назад прорвало трубу, в подъезде не горит свет').topics).toMatchObject([{ problem: 'stairway_light', hazard: false }]);
    expect(run('в прошлом году обещали ремонт, прорвало стояк').topics).toMatchObject([{ problem: 'pipe_leak', hazard: true }]);
  });
});
