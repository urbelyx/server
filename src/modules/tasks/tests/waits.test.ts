import { describe, expect, it } from 'vitest';
import { endedBy } from '../service/wait-end.ts';
import { briefLine, residentWaitWords } from '../service/wait-words.ts';
import { daysTo } from '../service/waits.ts';

const at = (status: 'assigned' | 'in_progress', assigneeId = 'a') => ({ status, assigneeId });

describe('ожидание без базы', () => {
  it('чем его кончает действие', () => {
    expect(endedBy(at('in_progress'), { status: 'done' })).toBe('done');
    expect(endedBy(at('assigned'), { status: 'closed' })).toBe('done');
    expect(endedBy(at('assigned'), { status: 'cancelled' })).toBe('cancelled');
    expect(endedBy(at('assigned'), { status: 'in_progress' })).toBe('returned');
    expect(endedBy(at('in_progress'), { status: 'assigned', assigneeId: 'b' })).toBe('moved');
    expect(endedBy(at('in_progress'), { status: 'new' })).toBe('moved');
    // Отдали тому же человеку — ждёт дальше.
    expect(endedBy(at('assigned'), { status: 'assigned', assigneeId: 'a' })).toBeNull();
  });
  it('дни считаются по числам, а не по часам', () => {
    expect(daysTo('2027-01-01', '2026-12-31')).toBe(1);
    expect(daysTo('2026-12-31', '2026-12-31')).toBe(0);
    expect(daysTo('не дата', '2026-12-31')).toBeNaN();
  });
  it('в уведомлении причина и день, жителю — без дня', () => {
    expect(briefLine({ workTypeTitle: 'Замена крана', wait: { reason: 'material', until: '2026-12-30' } }, 'Заявка')).toBe('Замена крана · ждёт материал до 30.12');
    expect(briefLine({ workTypeTitle: null, wait: null }, 'Заявка')).toBe('Заявка');
    expect(residentWaitWords('material')).toBe('ждём материалы');
    expect(residentWaitWords(null)).toBeNull();
  });
});
