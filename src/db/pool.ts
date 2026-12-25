import pg from 'pg';

export interface Queryable {
  query<R extends pg.QueryResultRow = pg.QueryResultRow>(
    text: string,
    values?: unknown[],
  ): Promise<pg.QueryResult<R>>;
}

/**
 * Предварительная сборка запросов (JIT) выключена: наши запросы короткие, а на базе за год она сама занимала до секунды
 * на каждый список сигналов и каждую фоновую проверку.
 */
export function createPool(databaseUrl: string): pg.Pool {
  return new pg.Pool({ connectionString: databaseUrl, max: 10, options: '-c jit=off' });
}

/** База прервала одно из двух встречных действий (взаимная блокировка). Сами данные верны: то же самое со второго раза проходит. */
export const interrupted = (err: unknown): boolean => {
  const { code = '', constraint = '' } = (err ?? {}) as { code?: string; constraint?: string };
  // Второй случай: два действия в один миг завели один и тот же сигнал. Со второго раза сигнал соседа уже виден.
  return ['40P01', '40001', '55P03'].includes(code) || (code === '23505' && constraint === 'signals_one_open');
};

/** Выполнить действия от имени организации: правило строк базы видит только её данные. */
export async function withOrg<T>(pool: pg.Pool, orgId: string, fn: (db: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('begin');
    await client.query(`select set_config('app.org_id', $1, true)`, [orgId]);
    const result = await fn(client);
    await client.query('commit');
    return result;
  } catch (err) {
    await client.query('rollback');
    throw err;
  } finally {
    client.release();
  }
}

const TRIES = 6;

/** Пауза перед повтором: растёт и у каждого своя, иначе те же соседи столкнулись бы снова. */
const pause = (tried: number) => new Promise((done) => setTimeout(done, Math.random() * 25 * 2 ** tried));

/**
 * То же, но прерванное базой повторяется целиком: иначе человек получил бы «ошибку сервера» только за то, что сосед в ту же секунду
 * нажал свою кнопку. Для работы, которая меняет одну базу: отправленное наружу повторилось бы.
 */
export async function withOrgRetry<T>(pool: pg.Pool, orgId: string, fn: (db: pg.PoolClient) => Promise<T>): Promise<T> {
  for (let tried = 1; ; tried += 1) {
    try {
      return await withOrg(pool, orgId, fn);
    } catch (err) {
      if (tried >= TRIES || !interrupted(err)) throw err;
      await pause(tried);
    }
  }
}
