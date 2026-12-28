// Заявка об опасности уже у диспетчера, а разговор идёт дальше: что бы житель ни нажал и ни ответил, второй заявки нет, «Проверьте заявку»
// и «Отправить» не появляются, а «Отменить» не предлагается. Данные выдуманные.
import { describe, expect, it } from 'vitest';
import { handle } from '../service/engine.ts';
import { emptyState, type DialogState, type Input, type Resident } from '../service/types.ts';
import { fakePorts, type Fake } from './fake-ports.ts';

const nobody: Resident = { phone: null, lastAddress: null };

/** Разговор после слов об опасности: строка — текст, `[действие]` — кнопка. */
async function after(ports: Fake, steps: string[], resident: Resident = nobody): Promise<{ state: DialogState; texts: string[]; actions: string[] }> {
  let state = emptyState();
  const texts: string[] = [];
  const actions: string[] = [];
  for (const s of ['пахнет газом', ...steps]) {
    const input: Input = s.startsWith('[') ? { kind: 'button', action: s.slice(1, -1) } : { kind: 'text', text: s };
    const out = await handle(ports, state, resident, input);
    state = out.state;
    texts.push(...out.replies.map((r) => r.text));
    actions.push(...out.replies.flatMap((r) => r.buttons.flat().map((b) => b.action ?? b.kind)));
  }
  return { state, texts, actions };
}

const PLACE = 'Выдуманная 15 кв 7';
const TALKS: [string, string[]][] = [
  ['кнопка «Без телефона» последним ответом', [PLACE, '[nophone]']],
  ['«не дам телефон» словами', [PLACE, 'не дам']],
  ['«Продолжить» и «Меню» посреди вопросов', ['[menu]', '[resume]', PLACE, '[resume]', '[nophone]']],
  ['общее место', ['Выдуманная 15', '[common]', '[nophone]']],
  ['старые кнопки: «Нет опасности», «Отправить»', ['[hz:no]', '[send]', PLACE, '[hz:no]', '[nophone]', '[send]', '[hz:yes]', '[send]']],
  ['«Дополнить» ту же заявку', ['[add:1]', PLACE, '[add:1]', '[nophone]']],
  ['адрес стёрли и назвали снова', [PLACE, '[edit_address]', 'Примерный 11 кв 3', '[nophone]']],
  ['телефон словами', [PLACE, '+7 900 000-00-00']],
  ['спросил про свои заявки', ['[my]', PLACE, '[my]', '[nophone]']],
];

describe('разговор после поднятой тревоги', () => {
  it.each(TALKS)('%s — заявка одна, проверять и отправлять нечего', async (_what, steps) => {
    const ports = fakePorts();
    const { state, texts, actions } = await after(ports, steps);
    expect(ports.submitted).toHaveLength(1);
    expect(texts.join('\n')).not.toContain('Проверьте заявку');
    expect(actions).not.toContain('send');
    expect(actions).not.toContain('drop');
    expect(state).toMatchObject({ step: 'idle', draft: null });
    expect(texts.some((t) => t.startsWith('Записал в заявку №1'))).toBe(true);
    expect(ports.requests[0]!.addressText).not.toBe('');
  });

  it('известный житель: телефон подставлен сам, после адреса спрашивать нечего', async () => {
    const ports = fakePorts();
    const { state, texts } = await after(ports, [PLACE], { phone: '+79000000001', lastAddress: null });
    expect(ports.submitted[0]!.draft.phone).toBe('+79000000001');
    expect(texts.at(-1)).toContain('телефон +79000000001');
    expect(state.draft).toBeNull();
  });
});
