import type pg from 'pg';
import { describe, expect, it } from 'vitest';
import { withOrgRetry } from '../pool.ts';

/** Подключение, которое только запоминает команды. */
function fake() {
  const said: string[] = [];
  const client = { query: async (q: string) => { said.push(q.split(' ')[0]!); return { rows: [] }; }, release: () => undefined };
  return { said, pool: { connect: async () => client } as unknown as pg.Pool };
}
const failing = (code: string, times: number) => {
  let left = times;
  return async () => {
    if (left-- > 0) throw Object.assign(new Error('прервано'), { code });
    return 'готово';
  };
};

describe('прерванное базой повторяется', () => {
  it('[4-F2] взаимная блокировка: вся работа заново, каждый раз своей транзакцией', async () => {
    const { pool, said } = fake();
    expect(await withOrgRetry(pool, 'o', failing('40P01', 2))).toBe('готово');
    expect(said).toEqual(['begin', 'select', 'rollback', 'begin', 'select', 'rollback', 'begin', 'select', 'commit']);
  });
  it('[4-F2] шесть раз подряд — дальше не повторяем', async () => {
    const { pool, said } = fake();
    await expect(withOrgRetry(pool, 'o', failing('40P01', 6))).rejects.toMatchObject({ code: '40P01' });
    expect(said.filter((q) => q === 'begin')).toHaveLength(6);
  });
  it('[5-F1] один сигнал завели двое сразу — тоже заново, а другой повтор значения — нет', async () => {
    const twice = (constraint: string) => {
      let left = 1;
      return async () => {
        if (left-- > 0) throw Object.assign(new Error('уже есть'), { code: '23505', constraint });
        return 'готово';
      };
    };
    expect(await withOrgRetry(fake().pool, 'o', twice('signals_one_open'))).toBe('готово');
    await expect(withOrgRetry(fake().pool, 'o', twice('tasks_number_key'))).rejects.toMatchObject({ code: '23505' });
  });
  it('[4-F2] другая ошибка — сразу отказ', async () => {
    const { pool, said } = fake();
    await expect(withOrgRetry(pool, 'o', failing('23505', 1))).rejects.toMatchObject({ code: '23505' });
    expect(said).toEqual(['begin', 'select', 'rollback']);
  });
});
