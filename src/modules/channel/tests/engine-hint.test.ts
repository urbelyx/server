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

  it('«где ваши люди» — статус заявок по помощнику; опасность — пометка для диспетчера', async () => {
    expect((await say('ну и где ваши люди уже третий день', { intent: 'application_status' })).state.draft).toBeNull();
    const d = (await say('Выдуманная 15 кв 7, в ванной всё мокрое', { problem: 'pipe_leak', hazard: true })).state.draft!;
    expect(d.aiHazard).toBe(true);
  });
});
