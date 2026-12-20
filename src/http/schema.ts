// Проверка входящих данных по формам из договора, без ручных копий схем.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

type Json = Record<string, unknown>;
interface Param {
  name: string;
  in: string;
  required?: boolean;
  schema: Json;
}

let spec: Json | null = null;
function load(): Json {
  if (!spec) spec = JSON.parse(readFileSync(resolve('contract/openapi.json'), 'utf8')) as Json;
  return spec;
}

/** Общая схема для Fastify: формы договора доступны как contract#/components/schemas/<имя>. */
export function contractSchema(): Json {
  return { $id: 'contract', components: (load() as { components: Json }).components };
}

const toContract = (s: Json): Json => JSON.parse(JSON.stringify(s).replaceAll('"#/components/', '"contract#/components/'));

function findOp(operationId: string): Json {
  for (const item of Object.values(load().paths as Record<string, Record<string, Json>>)) {
    for (const op of Object.values(item)) if (op.operationId === operationId) return op;
  }
  throw new Error(`Запроса ${operationId} нет в договоре`);
}

function resolveParam(p: Json): Param {
  const ref = p.$ref as string | undefined;
  if (!ref) return p as unknown as Param;
  const name = ref.split('/').pop()!;
  return (load() as { components: { parameters: Record<string, Param> } }).components.parameters[name]!;
}

function group(params: Param[], where: string): Json | undefined {
  const list = params.filter((p) => p.in === where);
  if (list.length === 0) return undefined;
  const properties = Object.fromEntries(list.map((p) => [p.name, toContract(p.schema)]));
  const required = list.filter((p) => p.required).map((p) => p.name);
  return { type: 'object', properties, required };
}

/** Схема Fastify для запроса договора: тело, параметры пути и строки запроса. */
export function schemaFor(operationId: string): Json {
  const op = findOp(operationId);
  const params = ((op.parameters as Json[] | undefined) ?? []).map(resolveParam);
  const body = (op.requestBody as { content?: { 'application/json'?: { schema: Json } } } | undefined)?.content?.[
    'application/json'
  ]?.schema;
  const out: Json = {};
  if (body) out.body = toContract(body);
  const path = group(params, 'path');
  const query = group(params, 'query');
  if (path) out.params = path;
  if (query) out.querystring = query;
  return out;
}

/** Тело запроса в договоре необязательно — пустое тело проверяется как пустой объект. */
export function bodyOptional(operationId: string): boolean {
  const rb = findOp(operationId).requestBody as { required?: boolean } | undefined;
  return rb !== undefined && rb.required !== true;
}
