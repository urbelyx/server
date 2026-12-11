// Проверка пачек: общая часть — по договору при приёме, каждая запись — отдельно,
// чтобы одна плохая запись не отклоняла всю пачку (она попадёт в rejected).
import { Ajv, type ValidateFunction } from 'ajv';
import addFormatsModule from 'ajv-formats';
import { contractSchema } from '../../../http/schema.ts';

type Json = Record<string, unknown>;
const addFormats = addFormatsModule as unknown as (ajv: Ajv) => Ajv;

let ajv: Ajv | null = null;
const validators = new Map<string, ValidateFunction>();

function instance(): Ajv {
  if (!ajv) {
    ajv = new Ajv({ strict: false, allErrors: false });
    addFormats(ajv);
    ajv.addSchema(contractSchema());
  }
  return ajv;
}

/** Проверить одну запись по форме договора. Возвращает текст ошибки без значений полей или null. */
export function checkItem(schemaName: string, item: unknown): string | null {
  let validate = validators.get(schemaName);
  if (!validate) {
    validate = instance().compile({ $ref: `contract#/components/schemas/${schemaName}` });
    validators.set(schemaName, validate);
  }
  if (validate(item)) return null;
  const e = validate.errors?.[0];
  return e ? `${e.instancePath || '/'} ${e.message ?? 'неверно'}` : 'неверно';
}

/**
 * Схема тела пачки для приёма: как в договоре, но записи в items проверяются позже по одной.
 * Пачки договора устроены как allOf: [BatchMeta, { items, ... }].
 */
export function relaxedBatch(batchName: string): Json {
  const schemas = (contractSchema().components as { schemas: Record<string, { allOf: Json[] }> }).schemas;
  const [meta, own] = schemas[batchName]!.allOf as [Json, Json & { properties: Json }];
  const properties = { ...own.properties, items: { type: 'array', maxItems: 500, items: { type: 'object' } } };
  const body = { allOf: [meta, { ...own, properties }] };
  return JSON.parse(JSON.stringify(body).replaceAll('"#/components/', '"contract#/components/')) as Json;
}
