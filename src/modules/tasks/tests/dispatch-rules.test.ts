import { describe, expect, it } from 'vitest';
import { byLoad, decide, mergeSpans, workWindows, type Worker } from '../service/dispatch-rules.ts';
import { decideDelivery } from '../service/rules.ts';

const H = 3_600_000;
const now = new Date('2026-12-23T10:00:00+05:00');
const at = (h: number) => now.getTime() + h * H;
const span = (from: number, to: number) => ({ from: at(from), to: at(to) });
const worker = (id: string, w: Partial<Worker> = {}): Worker => ({
  id, specialties: ['plumber'], offline: false, shifts: [span(-2, 6)], absences: [], load: 0, pending: 0, lastOfferedAt: null, ...w,
});
const need = { specialties: ['plumber'], universal: false };
const go = (workers: Worker[], n = need, min = 60) => decide(n, workers, min, now);

describe('кому предлагать', () => {
  it('наименее загруженные первыми, при равной загрузке — кому дольше не предлагали', () => {
    const d = go([worker('a', { load: 4 }), worker('b', { load: 1, lastOfferedAt: 20 }), worker('c', { load: 1, lastOfferedAt: 10 }), worker('d', { load: 1 })]);
    expect(d.kind === 'offer' && d.free.map((w) => w.id)).toEqual(['d', 'c', 'b', 'a']);
    expect([worker('b'), worker('a')].sort(byLoad).map((w) => w.id)).toEqual(['a', 'b']);
  });

  it('другая специальность не подходит, универсальная работа — любому', () => {
    const electrician = worker('e', { specialties: ['electrician'] });
    expect(go([electrician])).toEqual({ kind: 'manual', reason: 'no_candidates' });
    expect(go([electrician], { specialties: [], universal: true }).kind).toBe('offer');
  });

  it('специальность не настроена и работа не универсальная — человек', () => {
    expect(go([worker('a')], { specialties: [], universal: false })).toEqual({ kind: 'manual', reason: 'no_specialty' });
    expect(decide(null, [worker('a')], 60, now)).toEqual({ kind: 'manual', reason: 'no_specialty' });
  });

  it('до конца смены осталось мало — не предлагаем; вторая смена встык продлевает', () => {
    expect(go([worker('a', { shifts: [span(-8, 0.5)] })]).kind).toBe('manual');
    expect(go([worker('a', { shifts: [span(-8, 0.5), span(0.5, 9)] })]).kind).toBe('offer');
    expect(go([worker('a', { shifts: [span(-8, 0.5)] })], need, 15).kind).toBe('offer');
  });

  it('скоро начнётся отпуск — времени тоже мало', () => {
    expect(go([worker('a', { absences: [span(0.5, 100)] })])).toEqual({ kind: 'manual', reason: 'no_candidates' });
  });
});

describe('на смене никого', () => {
  it('служба не работает — ждём ближайшей подходящей смены, а не любой', () => {
    const d = go([worker('e', { specialties: ['electrician'], shifts: [span(2, 10)] }), worker('p', { shifts: [span(20, 28)] }), worker('q', { shifts: [span(44, 52)] })]);
    expect(d).toEqual({ kind: 'wait', until: at(20), alert: null });
  });

  it('смена идёт, подходящих нет — сразу людям; следующая смена известна — ещё и ждём', () => {
    const electrician = worker('e', { specialties: ['electrician'] });
    expect(go([electrician, worker('p', { shifts: [span(20, 28)] })])).toEqual({ kind: 'wait', until: at(20), alert: 'no_candidates' });
    const sick = worker('s', { absences: [span(-1, 10)] });
    expect(go([sick])).toEqual({ kind: 'manual', reason: 'no_candidates' });
    expect(go([worker('o', { offline: true })])).toEqual({ kind: 'manual', reason: 'no_candidates' });
  });

  it('график пустой — человек', () => {
    expect(go([worker('a', { shifts: [] })])).toEqual({ kind: 'manual', reason: 'no_schedule' });
  });

  it('смена придётся на отпуск — ждём следующую', () => {
    const d = go([worker('a', { shifts: [span(20, 28), span(44, 52)], absences: [span(15, 30)] })]);
    expect(d).toEqual({ kind: 'wait', until: at(44), alert: null });
  });

  it('рабочее время: смены встык сливаются, отсутствие вырезается из середины', () => {
    expect(mergeSpans([span(4, 8), span(0, 4), span(10, 12)])).toEqual([span(0, 8), span(10, 12)]);
    expect(workWindows({ shifts: [span(0, 8)], absences: [span(2, 3)] })).toEqual([span(0, 2), span(3, 8)]);
  });
});

it('доставка: без галочки — первому дежурному, с ней — подбор; другие службы не меняются', () => {
  expect(decideDelivery('on_duty', ['a', 'b'])).toMatchObject({ status: 'assigned', assigneeId: 'a', dispatch: false });
  expect(decideDelivery('on_duty', ['a', 'b'], true)).toMatchObject({ status: 'new', assigneeId: null, needsAttention: false, dispatch: true });
  expect(decideDelivery('via_master', [], true)).toMatchObject({ status: 'new', dispatch: false });
});
