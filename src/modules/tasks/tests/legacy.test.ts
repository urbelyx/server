import { describe, expect, it } from 'vitest';
import { legacyDescription, legacyNotes, premiseOf, sibayTime, type LegacyRequest } from '../service/from-legacy.ts';

const base: LegacyRequest = {
  number: 'A-0001', createdAt: '2026-11-01T05:00:00Z', status: 'in_progress', topic: 'Отопление', description: 'холодные батареи',
  address: 'ул. Выдуманная, д. 15, кв. 7', phone: null, priority: 'high', test: false, messages: [], events: [], reports: [], photos: [],
};

describe('перенос старых заявок: тексты', () => {
  it('описание: откуда, статус, приоритет, адрес и текст жителя', () => {
    expect(legacyDescription(base)).toBe('Перенесено из старой системы: заявка A-0001, там — «в работе», высокий приоритет.\nАдрес в заявке: ул. Выдуманная, д. 15, кв. 7\nхолодные батареи');
  });

  it('квартира из адреса', () => {
    expect(premiseOf('ул. Выдуманная, д. 15, кв. 7')).toBe('7');
    expect(premiseOf('ул. Выдуманная, 15, квартира 12а')).toBe('12а');
    expect(premiseOf('ул. Выдуманная, 15')).toBeNull();
  });

  it('время по Сибаю', () => {
    expect(sibayTime('2026-11-01T05:07:00Z')).toBe('01.11 10:07');
  });

  it('заметки: переписка и отчёты по времени, история — последней', () => {
    const notes = legacyNotes({
      ...base,
      messages: [
        { at: '2026-11-01T07:00:00Z', direction: 'resident', kind: 'message', body: 'спасибо' },
        { at: '2026-11-01T06:00:00Z', direction: 'staff', kind: 'clarification', body: 'какой подъезд?' },
      ],
      reports: [{ at: '2026-11-02T06:00:00Z', result: 'заменили кран', state: 'returned' }],
      events: [{ at: '2026-11-01T05:00:00Z', action: 'created' }, { at: '2026-11-02T06:00:00Z', action: 'completion_returned' }],
    });
    expect(notes.map((n) => n.text)).toEqual([
      'Сотрудник (уточнение): какой подъезд?',
      'Житель: спасибо',
      'Отчёт исполнителя (возвращён): заменили кран',
      'История в старой системе:\n01.11 10:00 — создана\n02.11 11:00 — отчёт возвращён',
    ]);
  });
});
