// Подсказка помощника (ИИ) в разговоре: правила главнее, подсказка — только там, где правила не справились, и выше порога.
import { describe, expect, it } from 'vitest';
import { handle } from '../service/engine.ts';
import { emptyState, type Hint, type Outcome } from '../service/types.ts';
import { fakePorts } from './fake-ports.ts';

const nobody = { phone: null, lastAddress: null };
const say = (text: string, hint: Partial<Hint> | null): Promise<Outcome> =>
  handle(fakePorts(), emptyState(), nobody, {
    kind: 'text', text, hint: hint && { intent: 'problem', problem: null, hazard: false, reference: null, confidence: 0.9, ...hint },
  });

describe('подсказка помощника', () => {
  it('правила вид не нашли — вид от помощника с пометкой', async () => {
    const d = (await say('Выдуманная 15 кв 7, батарея булькает и шипит', { problem: 'pipe_leak' })).state.draft!;
    expect(d).toMatchObject({ kind: 'pipe_leak', kindByAi: true, problem: 'батарея булькает и шипит' });
  });

  it('правила вид нашли — подсказка помощника не меняет его', async () => {
    const d = (await say('искрит розетка на кухне', { problem: 'pipe_leak' })).state.draft!;
    expect(d).toMatchObject({ kind: 'electrical_fault', kindByAi: false });
  });

  it('помощник уверенно уточняет грубый вид правил — берётся точный; чужую беду не подменяет', async () => {
    const hot = (await say('гор вода не идёт', { problem: 'no_hot_water', confidence: 0.99 })).state.draft!;
    expect(hot).toMatchObject({ kind: 'no_hot_water', kindByAi: true });
    const unsure = (await say('гор вода не идёт', { problem: 'no_hot_water', confidence: 0.7 })).state.draft!;
    expect(unsure).toMatchObject({ kind: 'no_water', kindByAi: false });
    const other = (await say('воды нет совсем', { problem: 'gas', confidence: 0.99 })).state.draft!;
    expect(other).toMatchObject({ kind: 'no_water', kindByAi: false });
  });

  it('уверенность ниже порога — подсказка не берётся', async () => {
    const d = (await say('Выдуманная 15 кв 7, батарея булькает и шипит', { problem: 'pipe_leak', confidence: 0.5 })).state.draft!;
    expect(d.kind).toBeNull();
  });

  it('жалобу без слов-примет правила не узнают, помощник — да', async () => {
    expect((await say('у нас беда в ванной', null)).state.draft).toBeNull();
    expect((await say('у нас беда в ванной', { problem: null })).state.step).toBe('address');
  });

  it('вопрос: тема справки от помощника, если правила тему не нашли', async () => {
    const o = await say('а батареи то включат или нет', { intent: 'question', reference: 'heating_season' });
    expect(o.replies[0]!.text).toBe('Ответ темы heating_season');
    expect(o.state.draft).toBeNull();
  });

  it('«где ваши люди» — статус заявок по помощнику', async () => {
    expect((await say('ну и где ваши люди уже третий день', { intent: 'application_status' })).state.draft).toBeNull();
  });
});

describe('помощник поднимает тревогу сам (решение владельца 24.12.2026)', () => {
  const QUIET = ['Выдуманная 15 кв 7, в ванной всё мокрое', 'у нас беда в ванной', 'а это нормально, что так гудит?', 'спасибо, но мы боимся заходить'];

  it('[4-G4] правила опасности не увидели, помощник уверен: заявка у диспетчера сразу, о чём бы он ещё ни подумал', async () => {
    for (const text of QUIET) {
      for (const intent of ['problem', 'question', 'application_status', 'human', 'thanks', 'no_problem', 'other'] as const) {
        const out = await say(text, { intent, hazard: true, reference: 'heating_season', confidence: 0.6 });
        expect(out.state.draft, `${text} / ${intent}`).toMatchObject({ number: expect.any(Number), hazard: 'yes', aiHazard: true });
        const said = out.replies.map((r) => r.text).join('\n');
        expect(said).toContain(`№${out.state.draft!.number}`);
        expect(said).toContain('112');
        expect(out.replies.flatMap((r) => r.buttons.flat()).map((b) => b.action)).not.toContain('drop');
      }
    }
  });

  it('[4-G4] не уверен — обычный разговор; опасность видят и правила — тревогу подняли они', async () => {
    expect((await say('у нас беда в ванной', { hazard: true, confidence: 0.59 })).state.draft?.number).toBeUndefined();
    const own = await say('пахнет газом', { hazard: true });
    expect(own.state.draft).toMatchObject({ number: expect.any(Number) });
    expect(own.state.draft!.aiHazard).toBeUndefined();
  });

  it('[4-G4] заявка уже у диспетчера: «всё в порядке» от помощника ничего не снимает и не понижает', async () => {
    const ports = fakePorts();
    const raised = await handle(ports, emptyState(), nobody, { kind: 'text', text: 'пахнет газом', hint: null });
    const { number } = raised.state.draft!;
    const calm: Hint = { intent: 'no_problem', problem: null, hazard: false, reference: null, confidence: 0.99 };
    const next = await handle(ports, raised.state, nobody, { kind: 'text', text: 'Выдуманная 15 кв 7', hint: calm });
    expect(next.state.draft).toMatchObject({ number, hazard: 'yes' });
  });
});
