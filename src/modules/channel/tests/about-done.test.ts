// Слова жителя о поданной заявке: просьба отменить, оценка и отзыв без кнопок.
import { describe, expect, it } from 'vitest';
import { asksCancel, scoreIn, wantsAnswer } from '../service/about-done.ts';
import { handle } from '../service/engine.ts';
import { normalize } from '../service/text.ts';
import { emptyState, type Outcome } from '../service/types.ts';
import { fakePorts, type Fake } from './fake-ports.ts';

const req = (number: number, status = 'in_progress', title = 'Течь') => ({ number, title, status, addressText: 'ул. Выдуманная, 15' });
function having(...items: ReturnType<typeof req>[]): Fake {
  const p = fakePorts();
  p.requests.push(...items);
  return p;
}
async function talk(ports: Fake, ...steps: string[]): Promise<Outcome> {
  let last: Outcome = { state: emptyState(), replies: [] };
  for (const s of steps) {
    last = await handle(ports, last.state, { phone: null, lastAddress: null }, s.startsWith('[') ? { kind: 'button', action: s.slice(1, -1) } : { kind: 'text', text: s });
  }
  return last;
}
const actions = (o: Outcome) => o.replies.flatMap((r) => r.buttons.flat().map((b) => b.action ?? b.kind));
const textOf = (o: Outcome) => o.replies.map((r) => r.text).join('\n');

describe('просьба отменить заявку', () => {
  it.each(['Отмените заявку, уже сделали сами', 'заявку снимите пожалуйста', 'Закройте мою заявку, больше не течёт кран', 'заявка уже не актуальна',
    'можно отменить заявку?', 'Уже не надо, сами починили', 'мастер больше не нужен', 'Отмените заявку №1'])('«%s» уходит в открытую заявку', async (said) => {
    const p = having(req(1));
    const o = await talk(p, said);
    expect(p.added).toEqual([{ number: 1, kind: 'message', text: said, photos: [] }]);
    expect(textOf(o)).toContain('Добавил к заявке №1');
    expect(o.state.draft).toBeNull();
  });

  it.each(['не отменяйте заявку', 'почему отменили заявку', 'закрыли заявку, а вода не идёт', 'снимите показания'])('«%s» — не просьба отменить', (said) => {
    expect(asksCancel(normalize(said))).toBe(false);
  });

  it('заявок несколько — спросить, в какую; номер назван — сразу в неё', async () => {
    const p = having(req(1), req(2));
    const o = await talk(p, 'отмените заявку');
    expect(actions(o)).toEqual(['add:1', 'add:2', 'menu']);
    await handle(p, o.state, { phone: null, lastAddress: null }, { kind: 'button', action: 'add:2' });
    await talk(p, 'отмените заявку 1');
    expect(p.added.map((a) => [a.number, a.text])).toEqual([[2, 'отмените заявку'], [1, 'отмените заявку 1']]);
  });

  it('начата новая заявка: поданных нет — черновик удаляется, есть — спросить', async () => {
    expect(textOf(await talk(having(), 'сломалась дверь', 'отмените заявку, сами сделали'))).toContain('Черновик заявки удалён');
    const p = having(req(1));
    const o = await talk(p, 'течёт батарея', 'отмените заявку, сами сделали');
    expect(actions(o)).toEqual(['add:1', 'drop', 'menu']);
    expect(o.state.draft).not.toBeNull();
    expect(p.added).toHaveLength(0);
  });

  it('названа опасность — тревога, а не отмена', async () => {
    const p = having(req(1));
    await talk(p, 'отмените заявку, пахнет газом на Выдуманной 15');
    expect(p.added.length + p.submitted.length).toBeGreaterThan(0);
    expect(p.submitted[0]?.draft.hazard).toBe('yes');
  });
});

describe('ответ на «Оцените работу» словами', () => {
  it.each([['5', 5], ['пять', 5], ['Отлично!', 5], ['4 балла', 4], ['оценка 2', 2], ['5, спасибо', 5]])('«%s» — оценка', async (said, score) => {
    const p = having(req(1, 'closed'));
    await talk(p, said);
    expect(p.rated).toEqual([{ number: 1, score }]);
  });

  it('низкая оценка цифрой — вопрос, что не так, как после кнопки', async () => {
    const p = having(req(1, 'closed'));
    expect((await talk(p, '2')).state.step).toBe('rate_comment');
    await talk(p, '[rate:1:2]');
    expect(scoreIn(normalize('дом 5'))).toBeNull();
  });

  it.each([['Пришли, но грязь оставили', true], ['мастер нахамил', true], ['сделали плохо', true], ['Всё сделали, спасибо', false], ['спасибо, все хорошо', false]])(
    '«%s» — отзыв к выполненной заявке', async (said, waiting) => {
      const p = having(req(1, 'closed'));
      const o = await talk(p, said, said);
      expect(p.feedbacks).toEqual([1, 2].map(() => ({ number: 1, text: said, photos: [], waiting })));
      expect(textOf(o)).toContain('Записал, диспетчер увидит');
      expect(o.state).toMatchObject({ step: 'idle', draft: null });
      expect(wantsAnswer(normalize(said))).toBe(waiting);
    });

  it.each(['опять течёт батарея', 'в подъезде грязь', 'соседи ушли и оставили мусор', 'пришли, а лифт не работает', 'когда сделали последний ремонт?', 'оставили мусор, Выдуманная 15'])(
    '«%s» — обычный приём, не отзыв', async (said) => {
      const p = having(req(1, 'closed'));
      await talk(p, said);
      expect(p.feedbacks).toHaveLength(0);
    });

  it('выполненной заявки нет — слова не считаются отзывом; номер квартиры в черновике — не оценка', async () => {
    const p = having();
    await talk(p, 'пришли, но грязь оставили');
    expect(p.feedbacks).toHaveLength(0);
    const q = having(req(1, 'closed'));
    const o = await talk(q, 'сломалась дверь, Выдуманная 15', '5');
    expect(o.state.draft?.flat).toBe('5');
    expect(q.rated).toHaveLength(0);
  });
});

it('подсказка «Передать диспетчеру» не повторяет «Или»', async () => {
  const text = textOf(await talk(having(), 'абвгд', 'абвгд'));
  expect(text).toContain('Или нажмите «Передать диспетчеру»');
  expect(text).not.toContain('Или выберите');
});
