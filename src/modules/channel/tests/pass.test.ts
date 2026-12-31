// «Передать диспетчеру» после двух неудач и ответ на вопрос диспетчера (решение владельца 25.12.2026, правило 3). Данные выдуманные.
import { describe, expect, it } from 'vitest';
import { handle } from '../service/engine.ts';
import { emptyState, type DialogState, type Input, type Outcome, type Resident } from '../service/types.ts';
import { fakePorts, type Fake } from './fake-ports.ts';

const nobody: Resident = { phone: null, lastAddress: null };
async function talk(ports: Fake, steps: string[], state: DialogState = emptyState()): Promise<Outcome[]> {
  const all: Outcome[] = [];
  for (const s of steps) {
    const input: Input = s.startsWith('[') ? { kind: 'button', action: s.slice(1, -1) } : { kind: 'text', text: s };
    const out = await handle(ports, state, nobody, input);
    all.push(out);
    state = out.state;
  }
  return all;
}
const offers = (o: Outcome) => o.replies.flatMap((r) => r.buttons.flat()).filter((b) => b.action === 'pass').length;

describe('бот не понимает жителя', () => {
  it('[7-1] дом не найден дважды: вторая неудача предлагает диспетчера, рассказ уходит целиком и один раз', async () => {
    const ports = fakePorts();
    const steps = await talk(ports, ['капает кран на кухне', 'Несуществующая 99', 'дом у леса 98', '[pass]', '[pass]']);
    expect(steps.map(offers)).toEqual([0, 0, 1, 0, 0]);
    expect(ports.passed).toHaveLength(1);
    expect(ports.passed[0]!.text).toContain('капает кран на кухне');
    expect(ports.passed[0]!.text).toContain('Несуществующая 99');
    expect(ports.passed[0]!.text).toContain('дом у леса 98');
    expect(ports.submitted).toEqual([]);
    expect(steps[3]!.state).toMatchObject({ step: 'idle', draft: null });
    expect(steps[3]!.replies[0]!.text).toContain('Передал диспетчеру');
  });

  it('[7-2] непонятные слова без заявки: передаются только они', async () => {
    const ports = fakePorts();
    const steps = await talk(ports, ['ыыы ооо', 'ффф ццц', '[pass]']);
    expect(steps.map(offers)).toEqual([0, 1, 0]);
    expect(ports.passed).toMatchObject([{ text: 'ыыы ооо\nффф ццц', photos: [] }]);
  });

  it('[7-3] понял между неудачами — счёт заново', async () => {
    const steps = await talk(fakePorts(), ['капает кран на кухне', 'Несуществующая 99', 'Выдуманная 15 кв 2', '[nophone]', 'ыыы']);
    expect(steps.map(offers)).toEqual([0, 0, 0, 0, 0]);
  });

  it('[7-4] приём закрыт: сказано, когда ответят', async () => {
    const ports = fakePorts();
    ports.hours = { open: false, next: { inDays: 1, weekday: 0, date: '2026-12-28', from: '08:00' } };
    const steps = await talk(ports, ['ыыы ооо', 'ффф ццц', '[pass]']);
    expect(ports.passed).toHaveLength(1);
    expect(steps[2]!.replies[0]!.text).toContain('завтра в 8:00');
  });
});

describe('диспетчер попросил уточнить', () => {
  const asked = (): DialogState => ({ ...emptyState(), clarify: { story: 'Не работает', until: new Date(Date.now() + 3_600_000).toISOString() } });
  it('[7-5] следующие слова — ответ ему, вместе с прежними, и только один раз', async () => {
    const ports = fakePorts();
    const steps = await talk(ports, ['домофон в третьем подъезде'], asked());
    expect(ports.passed).toMatchObject([{ text: 'Не работает\nУточнил: домофон в третьем подъезде' }]);
    expect(steps[0]!.state.clarify).toBeUndefined();
  });
  it('[7-6] опасность и команды идут своим порядком; просроченный вопрос забыт', async () => {
    const ports = fakePorts();
    await talk(ports, ['Пахнет газом'], asked());
    await talk(ports, ['меню'], asked());
    await talk(ports, ['домофон'], { ...asked(), clarify: { story: 'Не работает', until: new Date(Date.now() - 1000).toISOString() } });
    expect(ports.passed).toEqual([]);
  });
});
