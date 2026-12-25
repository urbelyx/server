// Вопрос и неисправность в одном сообщении: житель получает ответ справки, а неисправность не теряется. Данные выдуманы.
import { describe, expect, it } from 'vitest';
import { handle } from '../service/engine.ts';
import { emptyState, type Hint, type MyRequest, type Outcome } from '../service/types.ts';
import { fakePorts } from './fake-ports.ts';

const TOPICS = ['billing', 'recalculation', 'meter_readings', 'water_outage', 'emergency_phones', 'office_hours', 'garbage', 'intercom', 'capremont', 'documents'];
const nobody = { phone: null, lastAddress: null };

async function say(text: string, hint: Partial<Hint> | null = null, open: MyRequest[] = []): Promise<Outcome> {
  const ports = fakePorts(TOPICS);
  ports.requests.push(...open);
  return handle(ports, emptyState(), nobody, {
    kind: 'text', text, hint: hint && { intent: 'problem', problem: null, hazard: false, reference: null, confidence: 0.9, ...hint },
  });
}
const texts = (o: Outcome) => o.replies.map((r) => r.text);

describe('вопрос и неисправность вместе', () => {
  it('«батареи холодные, сделайте перерасчёт» — ответ справки и заявка с полным текстом', async () => {
    const o = await say('Выдуманная 15 кв 7, батареи холодные, сделайте перерасчёт');
    expect(texts(o)).toEqual(['Ответ темы recalculation', expect.stringMatching(/^А о неисправности оформлю отдельную заявку\.\n\nОставьте телефон/u)]);
    expect(o.replies[0]!.buttons).toEqual([]);
    expect(o.state.step).toBe('phone');
    expect(o.state.draft).toMatchObject({ kind: 'no_heating', flat: '7', house: { houseId: 'h1' }, problem: 'батареи холодные, сделайте перерасчёт' });
  });

  it.each([
    ['батареи холодные сделайте перерасчет', 'recalculation'],
    ['Батареи холодные вторую неделю, как сделать перерасчёт?', 'recalculation'],
    ['Сделайте перерасчет, потому что батареи холодные', 'recalculation'],
    ['отопления не было и нет, сделайте перерасчет', 'recalculation'],
    ['слабый напор воды, сделайте перерасчет', 'recalculation'],
    ['в квартире холодно, а квитанция пришла на полную сумму', 'billing'],
    ['Прорвало трубу! и куда платить за квитанцию', 'billing'],
    ['течёт батарея, и ещё подскажите как передать показания', 'meter_readings'],
    ['пахнет газом, и нужна справка о составе семьи', 'documents'],
    ['Не работает домофон и в подъезде не горит свет', 'intercom'],
    ['засор канализации, контейнеры переполнены мусором', 'garbage'],
    ['Капитальный ремонт сделали и крыша течет', 'capremont'],
    ['Почему отключили воду? И кран течёт на кухне', 'water_outage'],
    ['нет воды, когда включат?', 'water_outage'],
    ['горячей воды нет когда дадут', 'water_outage'],
    ['Выдуманная, нет горячей воды, плановое отключение сколько продлится', 'water_outage'],
    ['Течёт кран. Какой график работы ЖЭУ?', 'office_hours'],
    ['искрит розетка, телефон аварийной службы?', 'emergency_phones'],
  ])('%s', async (text, topic) => {
    const o = await say(text);
    expect(texts(o)[0]).toBe(`Ответ темы ${topic}`);
    expect(o.state.draft?.problem).toBeTruthy();
    // «Течёт» — признак беды: об опасности спрашиваем раньше адреса.
    expect(o.state.step).toBe(/теч[её]т/iu.test(text) ? 'hazard' : 'address');
  });

  it.each([
    'сделайте перерасчет', 'не пришла квитанция', 'в квитанции нет горячей воды', 'в квитанции не та сумма за отопление',
    'перерасчет за отключение горячей воды', 'батареи были холодные, сейчас тепло, сделайте перерасчет', 'в ноябре не было отопления, сделайте перерасчет',
    'вода уже есть, сделайте перерасчет', 'как передать показания, если счетчик сломался', 'не работает домофон',
    'домофон не работает, ключ от подъезда не открывает дверь', 'мусор не вывозят, воняет', 'куда звонить если нет света',
    'Когда дадут горячую воду?', 'почему отключили горячую воду',
  ])('только вопрос, заявки нет: %s', async (text) => {
    const o = await say(text);
    expect(texts(o)).toEqual([expect.stringMatching(/^Ответ темы /u)]);
    expect(o.state.draft).toBeNull();
  });

  it('помощник видит жалобу рядом с перерасчётом — заявка; для домофона его слова «жалоба» мало', async () => {
    expect((await say('у нас беда в ванной, сделайте перерасчет', {})).state.draft).not.toBeNull();
    expect((await say('у нас беда в ванной, сделайте перерасчет', { confidence: 0.7 })).state.draft).toBeNull();
    expect((await say('не работает домофон', {})).state.draft).toBeNull();
  });
});

describe('нет воды, света или тепла, и вопрос «когда» без согласованного ответа', () => {
  it.each(['нет света, когда включат?', 'батареи холодные, когда дадут отопление?', 'нет света уже час, это надолго?'])('сроки не придумываем, заявку начинаем: %s', async (text) => {
    const o = await say(text);
    expect(texts(o)).toEqual([expect.stringMatching(/^Проверю, есть ли по вашему адресу сведения об отключении\. Если их нет, оформлю заявку\.\n\nНапишите адрес/u)]);
    expect(o.state.draft?.problem).toBeTruthy();
  });

  it('адрес уже назван, отключения нет — прямо говорим, что срока не знаем', async () => {
    expect(texts(await say('Выдуманная 15 кв 7, нет света, когда включат?'))[0]).toMatch(/^Когда включат, сказать не могу: сведений о сроках у меня нет/u);
  });

  it('просто «нет света» — без лишних пояснений', async () => {
    expect(texts(await say('нет света'))[0]).toMatch(/^Напишите адрес/u);
  });
});

describe('неисправность вместе с «где мастер» и «позовите диспетчера»', () => {
  const mine: MyRequest = { number: 5, title: 'Течь', status: 'assigned', addressText: 'ул. Выдуманная, 15' };

  it.each(['батарея течёт, когда придёт мастер?', 'прорвало трубу, соедините с оператором', 'Течёт крыша, кто обслуживает наш дом?'])('заявок нет — новая заявка: %s', async (text) => {
    expect((await say(text)).state.draft?.problem).toBeTruthy();
  });

  it('заявка уже в работе — показываем её, новую сами не начинаем', async () => {
    const o = await say('батарея течёт, когда придёт мастер?', null, [mine]);
    expect(texts(o)[0]).toContain('№5');
    expect(o.state.draft).toBeNull();
  });
});
