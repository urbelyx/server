import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../../app.ts';
import { whyFailed } from '../failure.ts';

const broken = () => Object.assign(new Error('Key (phone)=(+79990001122) already exists'), { name: 'error', code: '40P01', constraint: 'tasks_number_key' });

describe('причина ошибки сервера', () => {
  afterEach(() => vi.restoreAllMocks());

  it('вид, код, ограничение и место в программе; значений из базы нет', () => {
    const why = whyFailed(broken());
    expect(why).toMatch(/^error; 40P01; tasks_number_key; at .*failure\.test\.ts/);
    expect(why).not.toContain('79990001122');
    expect(whyFailed(undefined)).toBe('неизвестная ошибка');
  });

  it('ответ 500 человеку без подробностей, причина — в журнале программы под тем же номером запроса', async () => {
    const written = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    const app = buildApp({ authenticate: async () => { throw broken(); } });
    const res = await app.inject('/me');
    await app.close();
    expect(res.statusCode).toBe(500);
    expect(res.json()).toMatchObject({ code: 'internal', message: 'Ошибка сервера' });
    const line = String(written.mock.calls[0]?.[0]);
    expect(line).toContain(`GET /me (${res.json().requestId}): error; 40P01`);
    expect(line).not.toContain('79990001122');
  });
});
