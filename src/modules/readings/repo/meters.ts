// Приборы жителя для бота и факты прибора для проверки показания. Только по подтверждённым привязкам жителя.
import type { Queryable } from '../../../db/pool.ts';
import type { MeterFacts } from '../service/check.ts';

export interface ResidentMeter {
  id: string;
  service: string;
  serialNumber: string | null;
  premise: string | null;
  accountNumber: string;
}

const MINE = `from integration.meters m
  join channel.account_links l on l.connector = m.connector and l.account_external_id = m.account_external_id
    and l.resident_id = $1 and l.status = 'confirmed'
  join integration.accounts a on a.connector = m.connector and a.external_id = m.account_external_id`;

/** Действующие приборы на подтверждённых счетах жителя (не больше 8 — столько кнопок в боте). */
export async function residentMeters(db: Queryable, residentId: string): Promise<ResidentMeter[]> {
  const { rows } = await db.query<ResidentMeter>(
    `select distinct on (a.number, m.service, m.id) m.id, m.service, m.serial_number as "serialNumber", a.premise,
       a.number as "accountNumber"
     ${MINE} where m.active order by a.number, m.service, m.id limit 8`,
    [residentId],
  );
  return rows;
}

export interface OwnMeter extends MeterFacts {
  id: string;
  service: string;
  linkId: string;
  connector: string;
  externalId: string;
  accountExternalId: string;
}

/** Прибор, если он на подтверждённом счёте жителя, с последним показанием и расходом за полгода. */
export async function ownMeter(db: Queryable, residentId: string, meterId: string): Promise<OwnMeter | null> {
  const { rows } = await db.query(
    `select m.id, m.service, l.id as "linkId", m.connector, m.external_id as "externalId",
       m.account_external_id as "accountExternalId", m.active, m.tariffs, m.digits,
       to_char(m.next_verification_on, 'YYYY-MM-DD') as "nextVerificationOn",
       (select json_build_object('value', trim_scale(r.value)::text, 'readOn', to_char(r.read_on, 'YYYY-MM-DD')) from integration.readings r
         where r.connector = m.connector and r.meter_external_id = m.external_id order by r.read_on desc, r.external_id desc limit 1) as last,
       coalesce((select array_agg(x.consumption::text) from (select r.consumption from integration.readings r
         where r.connector = m.connector and r.meter_external_id = m.external_id and r.consumption is not null
           and r.read_on > current_date - 190 order by r.read_on desc limit 6) x), '{}') as consumptions
     ${MINE} where m.id = $2 limit 1`,
    [residentId, meterId],
  );
  return (rows[0] as OwnMeter | undefined) ?? null;
}
