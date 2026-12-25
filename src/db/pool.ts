import pg from 'pg';

export interface Queryable {
  query<R extends pg.QueryResultRow = pg.QueryResultRow>(
    text: string,
    values?: unknown[],
  ): Promise<pg.QueryResult<R>>;
}

/**
 * Для самого ядра: запрос к базе, которая зависла, кончается ошибкой, а не ждёт вечно, — иначе вместе с ней навсегда встали бы и люди,
 * и фоновые проверки. Командам обслуживания пределов не ставим: перенос данных на большой базе идёт минутами.
 */
const LIMITS = { connectionTimeoutMillis: 15_000, statement_timeout: 120_000, query_timeout: 130_000 };

/**
 * Предварительная сборка запросов (JIT) выключена: наши запросы короткие, а на базе за год она сама занимала до секунды
 * на каждый список сигналов и каждую фоновую проверку.
 */
export function createPool(databaseUrl: string, limits: Partial<typeof LIMITS> = {}): pg.Pool {
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 10, options: '-c jit=off', keepAlive: true, ...limits });
  // База разорвала связь. Свободное подключение пул заменит сам, занятое вернёт ошибку своему запросу; без этих обработчиков останавливалось всё ядро.
  pool.on('error', () => void process.stderr.write('Связь с базой оборвалась, подключаемся заново\n'));
  pool.on('connect', (client) => void client.on('error', () => undefined));
  return pool;
}

export const createServerPool = (databaseUrl: string): pg.Pool => createPool(databaseUrl, LIMITS);

const LOST_CODES = new Set(['57P01', '57P02', '57P03', '53300', 'ECONNREFUSED', 'ECONNRESET', 'EPIPE', 'ETIMEDOUT', 'EHOSTUNREACH', 'ENETUNREACH', 'ENOTFOUND', 'EAI_AGAIN']);
const LOST_WORDS = /^(?:Connection terminated|timeout exceeded when trying to connect|Client has encountered a connection error|Query read timeout|Cannot use a pool after)/;

/** База не отвечает или разорвала связь. Работа здесь ни при чём: её повторяют, когда база вернётся. */
export function lostBase(err: unknown): boolean {
  const e = (err ?? {}) as { code?: unknown; message?: unknown };
  const code = String(e.code ?? '');
  return LOST_CODES.has(code) || code.startsWith('08') || LOST_WORDS.test(String(e.message ?? ''));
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
  let broken: Error | undefined;
  try {
    await client.query('begin');
    await client.query(`select set_config('app.org_id', $1, true)`, [orgId]);
    const result = await fn(client);
    await client.query('commit');
    return result;
  } catch (err) {
    // Отменять уже не через что: база отменит сама, а подключение больше не нужно. Наружу идёт первая ошибка, а не эта.
    await client.query('rollback').catch((e: Error) => { broken = e; });
    throw err;
  } finally {
    client.release(broken);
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
