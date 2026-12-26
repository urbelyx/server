// Жалоба во время известного отключения — разговор на выдуманных данных (решение владельца 23.12).
import { describe, expect, it } from 'vitest';
import { handle } from '../service/engine.ts';
import { emptyState, type DialogState, type OutageInfo, type Outcome } from '../service/types.ts';
import { fakePorts, type Fake } from './fake-ports.ts';

const water: OutageInfo = {
  id: 'o1', resource: 'cold_water', planned: false, reason: 'Порыв на вводе.', until: new Date('2026-12-23T13:00:00Z'), overdue: false, part: false,
};
const during = (o: Partial<OutageInfo> = {}): Fake => ({ ...fakePorts(), off: { ...water, ...o } });

async function talk(ports: Fake, steps: string[]): Promise<Outcome & { all: string[] }> {
  let state: DialogState = emptyState();
  let last: Outcome = { state, replies: [] };
  const all: string[] = [];
  for (const s of steps) {
    last = await handle(ports, state, { phone: null, lastAddress: null }, s.startsWith('[') ? { kind: 'button', action: s.slice(1, -1) } : { kind: 'text', text: s });
    state = last.state;
    all.push(...last.replies.map((r) => r.text));
  }
  return { ...last, all };
}
const HOME = 'Выдуманная 15 кв 7';

describe('отключение известно', () => {
  it('причина и срок по Екатеринбургу, вопрос о масштабе; «во всём доме» — сохранено без ремонтной заявки', async () => {
    const ports = during();
    const o = await talk(ports, [`${HOME}, нет холодной воды`]);
    expect(o.state.step).toBe('outage_scale');
    expect(o.all).toHaveLength(1);
    expect(o.all[0]).toMatch(/аварийное отключение холодной воды\. Причина: Порыв на вводе\. Обещают восстановить: 23 декабря в 18:00\./u);
    const done = await talk(ports, [`${HOME}, нет холодной воды`, '[out:house]']);
    expect(done.all.at(-1)).toContain('Обращение №101 сохранил и связал');
    expect(done.state.draft).toBeNull();
    expect(ports.submitted).toHaveLength(0);
    expect(ports.reported).toHaveLength(1);
  });

  it('адрес назван следующим сообщением; срок неизвестен — не придумываем', async () => {
    const o = await talk(during({ until: null }), ['нет воды, когда включат?', HOME]);
    expect(o.all[0]).toContain('Проверю, есть ли по вашему адресу');
    expect(o.all.at(-1)).toContain('Срок восстановления пока не сообщили');
  });

  it.each(['да во всем доме', 'у соседей тоже нет', 'не знаю'])('ответ словами: %s', async (text) => {
    const ports = during();
    await talk(ports, [`${HOME}, нет воды`, text]);
    expect(ports.reported).toHaveLength(1);
  });

  it('сразу сказал «во всём доме» — вопроса нет, сохранено', async () => {
    const ports = during();
    const o = await talk(ports, [`${HOME}, нет воды во всём доме`]);
    expect(ports.reported).toHaveLength(1);
    expect(o.all[0]).toContain('Порыв на вводе');
  });

  it('только у меня — обычная заявка, второй раз не спрашиваем', async () => {
    const ports = during();
    const o = await talk(ports, [`${HOME}, нет воды`, '[out:own]', '+7 900 000-00-00', '[hz:no]', '[send]']);
    expect(o.all.filter((t) => t.includes('Так во всём доме'))).toHaveLength(1);
    expect(ports.submitted[0]!.draft.outage).toEqual({ id: 'o1', answer: 'own' });
  });

  it('отключена часть дома: про подъезд решает диспетчер', async () => {
    const o = await talk(during({ part: true }), [`${HOME}, нет воды`, '[out:part]']);
    expect(o.all[0]).toContain('В части вашего дома');
    expect(o.state.draft?.outage?.answer).toBe('check');
  });
});

describe('обычный порядок', () => {
  it('срок прошёл — без вопроса о масштабе, заявка уходит диспетчеру', async () => {
    const ports = during({ overdue: true });
    const o = await talk(ports, [`${HOME}, нет воды`, '+7 900 000-00-00', '[hz:no]', '[send]']);
    expect(o.all.filter((t) => t.includes('срок восстановления уже прошёл'))).toHaveLength(1);
    expect(ports.submitted[0]!.draft.outage?.answer).toBe('check');
    expect(ports.reported).toHaveLength(0);
  });

  it.each(['нет воды, течёт кран', 'нет воды только у меня', 'нет света, искрит розетка'])('своя поломка или опасность: %s', async (text) => {
    const o = await talk(during(), [`${HOME}, ${text}`]);
    expect(o.state.step).not.toBe('outage_scale');
    expect(o.state.draft).not.toBeNull();
  });

  it('пока житель отвечал, отключение завершили — жалоба не теряется, становится заявкой', async () => {
    const ports = during();
    const first = await talk(ports, [`${HOME}, нет воды`]);
    ports.off = null;
    const o = await handle(ports, first.state, { phone: null, lastAddress: null }, { kind: 'button', action: 'out:house' });
    expect(o.state).toMatchObject({ step: 'phone', draft: { problem: 'нет воды' } });
    expect(o.state.draft!.outage).toBeUndefined();
  });

  it('отмена на вопросе о масштабе работает как обычно', async () => {
    const o = await talk(during(), [`${HOME}, нет воды`, 'отмена']);
    expect(o.state.draft).toBeNull();
  });
});
