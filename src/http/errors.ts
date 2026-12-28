// Ошибки с кодом для программы и текстом для человека, без персональных данных.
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
