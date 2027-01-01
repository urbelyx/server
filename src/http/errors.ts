// Ошибки с кодом для программы и текстом для человека, без персональных данных.
import { lostBase } from '../db/pool.ts';

export class HttpError extends Error {
  status: number;
  code: string;
  /** Отказано, но опасность из слов к действию услышана: слова сохранены, людей зовут. */
  dangerHeard?: true;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export const notFound = () => new HttpError(404, 'not_found', 'Не найдено');
export const forbidden = () => new HttpError(403, 'forbidden', 'Нет права на действие');
export const badRequest = (message: string) => new HttpError(400, 'bad_request', message);
export const conflict = (message: string, code = 'conflict') => new HttpError(409, code, message);

const PG: Record<string, () => HttpError> = {
  '23505': () => conflict('Такая запись уже есть'),
  '23503': () => badRequest('Ссылка на несуществующую запись'),
  '23514': () => badRequest('Значение не проходит проверку'),
  '22P02': () => badRequest('Неверный формат значения'),
  '22007': () => badRequest('Неверный формат даты'),
};

/** Перевод ошибок базы в понятные ответы. Остальное — ошибка сервера. */
export function fromDbError(err: unknown): HttpError | null {
  const code = (err as { code?: string })?.code;
  return code && PG[code] ? PG[code]() : null;
}

/** Подключения не дождались: действие не начиналось. */
const NOT_STARTED = new Set(['57P03', '53300', 'ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH', 'ENOTFOUND', 'EAI_AGAIN']);

/**
 * База не отвечает или все подключения заняты — это не ошибка программы: через минуту то же самое пройдёт. Текст для человека или null.
 * Связь оборвалась посреди изменения — сохранилось ли оно, не знаем, и говорим об этом.
 */
export function baseTrouble(err: unknown, method: string): string | null {
  if (!lostBase(err)) return null;
  const { code = '', message = '' } = (err ?? {}) as { code?: string; message?: string };
  const reading = method === 'GET' || method === 'HEAD';
  if (reading || NOT_STARTED.has(code) || message.startsWith('timeout exceeded when trying to connect')) return 'Сервер занят. Повторите через минуту';
  return 'Сервер не успел ответить. Проверьте, сохранилось ли действие, и повторите через минуту';
}
