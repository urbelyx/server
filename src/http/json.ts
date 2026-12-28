// Разбор тела запроса. Нулевой символ PostgreSQL в тексте не хранит, и раньше из-за него терялось всё сообщение жителя или запись звонка.
import type { FastifyInstance } from 'fastify';

/** В JSON он бывает только записью \u0000. Чётное число косых черт перед «u0000» — это уже обычный текст. */
const ZERO = /(?<!\\)((?:\\\\)*)\\u0000/g;

/** Обычный разбор JSON, но без нулевых символов в строках. */
export function addJsonParser(app: FastifyInstance): void {
  const parse = app.getDefaultJsonParser('error', 'error');
  app.removeContentTypeParser('application/json');
  app.addContentTypeParser<string>('application/json', { parseAs: 'string' }, (request, body, done) => {
    parse(request, body.replace(ZERO, '$1'), done);
  });
}
