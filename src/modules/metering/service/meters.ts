// Приборы для людей: список с привязками, привязка и отвязка, подсказки дома.
import type { PoolClient } from 'pg';
import { badRequest, conflict, notFound } from '../../../http/errors.ts';
import { houseAddresses, houseExists, houseForLabel } from '../../houses/index.ts';
import { record } from '../../journal/index.ts';
import type { Principal } from '../../rights/index.ts';
import { closeLink, insertLink, linksOf, openLinkForUpdate, type LinkInput } from '../repo/links.ts';
import { getMeter, lastDays, listMeterRows, type MeterRow } from '../repo/meters.ts';
import { listOutages } from '../repo/outages.ts';

/** Сутки накануне даты ГГГГ-ММ-ДД. */
function dayBefore(day: string): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

export async function meterViews(db: PoolClient, rows: MeterRow[]) {
  const ids = rows.map((r) => r.id);
  const links = await linksOf(db, ids);
  const addresses = await houseAddresses(db, [...new Set(links.map((l) => l.houseId))]);
  const last = await lastDays(db, ids);
  const outages = new Map((await listOutages(db, true)).filter((o) => o.meterId).map((o) => [o.meterId!, o.id]));
  return rows.map((r) => ({
    id: r.id, connector: r.connector, externalId: r.externalId, label: r.label, resource: r.resource,
    modelCode: r.modelCode, serial: r.serial, active: r.active, lastDay: last.get(r.id) ?? null,
    openOutage: outages.get(r.id) ?? null,
    links: links.filter((l) => l.meterId === r.id).map((l) => ({
      houseId: l.houseId, houseAddress: addresses.get(l.houseId) ?? '', input: l.input, from: l.from, to: l.to,
      confirmedBy: l.confirmedBy,
    })),
  }));
}

export async function listMeters(db: PoolClient, q: { houseId?: string; linked?: boolean }) {
  return { items: await meterViews(db, await listMeterRows(db, q)) };
}

async function viewOf(db: PoolClient, id: string) {
  const row = await getMeter(db, id);
  if (!row) throw notFound();
  return (await meterViews(db, [row]))[0]!;
}

/** Привязать с даты `from`; действующая связь закрывается днём раньше. Сутки до `from` остаются за прежним домом. */
export async function linkMeter(db: PoolClient, me: Principal, id: string, b: { houseId: string; input: LinkInput; from: string }) {
  if (!(await getMeter(db, id))) throw notFound();
  if (!(await houseExists(db, b.houseId))) throw badRequest('Дом не найден в реестре');
  const open = await openLinkForUpdate(db, id);
  if (open && open.from >= b.from) throw conflict('Дата раньше начала или в день начала действующей привязки');
  if (open) await closeLink(db, open.id, dayBefore(b.from), 'Перепривязка');
  const linkId = await insertLink(db, me.orgId, { meterId: id, houseId: b.houseId, input: b.input, from: b.from, confirmedBy: me.userId });
  await record(db, { orgId: me.orgId, actorId: me.userId, action: 'metering.meter_linked', objectType: 'meter', objectId: id,
    details: { linkId, houseId: b.houseId, input: b.input, from: b.from, closedLinkId: open?.id ?? null } });
  return viewOf(db, id);
}

export async function unlinkMeter(db: PoolClient, me: Principal, id: string, b: { to: string; reason: string }) {
  if (!(await getMeter(db, id))) throw notFound();
  const open = await openLinkForUpdate(db, id);
  if (!open) throw conflict('У прибора нет действующей привязки');
  if (b.to < open.from) throw badRequest('Дата раньше начала привязки');
  await closeLink(db, open.id, b.to, b.reason);
  await record(db, { orgId: me.orgId, actorId: me.userId, action: 'metering.meter_unlinked', objectType: 'meter', objectId: id,
    details: { linkId: open.id, to: b.to } });
  return viewOf(db, id);
}

/** Пометки в названии прибора, которые к адресу не относятся: «(ввод 2)», «, ввод 1», «(подвал)», «п.». */
export function labelAddress(label: string): { text: string; input: LinkInput; note: string | null } {
  const notes: string[] = [];
  let text = label.replace(/\(([^)]*)\)/g, (_m, inner: string) => (notes.push(inner.trim()), ' '));
  text = text.replace(/,?\s*ввод\s*\d+/gi, (m) => (notes.push(m.replace(/^,\s*/, '').trim()), ' '));
  text = text.replace(/\s+п\.\s*$/i, () => (notes.push('пометка «п.»'), ' '));
  const lower = label.toLowerCase();
  const input: LinkInput = /гвс|горяч/.test(lower) ? 'hot_water' : 'heating';
  return { text: text.replace(/\s+/g, ' ').trim(), input, note: notes.length ? `В названии: ${notes.join(', ')}` : null };
}

/** Подсказки дома для приборов без привязки. Связь ставит человек. */
export async function linkSuggestions(db: PoolClient) {
  const rows = (await listMeterRows(db, { linked: false })).filter((r) => r.active);
  const items = [];
  const unmatched = [];
  for (const r of rows) {
    const parsed = labelAddress(r.label);
    const houseId = (await houseForLabel(db, parsed.text)) ?? (r.addressText ? await houseForLabel(db, r.addressText) : null);
    if (!houseId) unmatched.push({ meterId: r.id, label: r.label });
    else items.push({ meterId: r.id, label: r.label, houseId, input: parsed.input, note: parsed.note });
  }
  const addresses = await houseAddresses(db, items.map((i) => i.houseId));
  return { items: items.map((i) => ({ ...i, houseAddress: addresses.get(i.houseId) ?? '' })), unmatched };
}

