// Соединяет отчёты с телефона и сигналы: задачи и сигналы не ссылаются друг на друга по кругу.
import { closeSignals, openSignal } from '../modules/signals/index.ts';
import { connectSignals } from '../modules/tasks/index.ts';

export function connectReportSignals(): void {
  connectSignals({
    open: (db, { personId, ...s }) => openSignal(db, { ...s, personIds: personId ? [personId] : [] }),
    close: (db, s) => closeSignals(db, s),
  });
}
