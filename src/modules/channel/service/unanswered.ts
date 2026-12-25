// Житель не ответил, есть ли опасность (решение владельца 25.12.2026): через две минуты молчания его сообщение уходит диспетчеру с отметкой
// «проверьте». Тревоги по нему нет — её поднимут «да», слова об опасности или диспетчер. Вопрос остаётся, ответ попадёт в эту же заявку.
import type pg from 'pg';
import { withOrgRetry } from '../../../db/pool.ts';
import { nextUnanswered } from '../repo/unfinished.ts';
import { T } from './replies.ts';
import { leaveTalk } from './talk.ts';
import { TT } from './talk-replies.ts';
import { sendUnanswered } from './process.ts';
import type { DialogState, Draft, Outcome, Ports, Resident } from './types.ts';

const ANSWER_MS = 2 * 60_000;
const AT_ONCE = 200;

/** Что известно, то и уходит: адреса и телефона может не быть. */
export async function withoutAnswer(ports: Ports, state: DialogState, resident: Resident): Promise<Outcome> {
  const s = leaveTalk(state);
  const draft: Draft = { ...s.draft!, phone: s.draft!.phone ?? resident.phone, noAnswer: true };
  const seq = s.seq + 1;
  const { number } = await ports.submit(draft, seq);
  const sent: Draft = { ...draft, photos: [], asked: undefined, silent: true, number, raisedAt: new Date().toISOString() };
  return {
    state: { ...s, step: 'hazard', acc: undefined, rd: undefined, seq, draft: sent },
    replies: [{ ...T.askHazard, text: `${TT.noAnswer(number)}\n\n${T.askHazard.text}` }],
  };
}

/** Каждый разговор — своей транзакцией: сбой в одном не задерживает остальных. К нему вернёмся через минуту. */
export async function passUnanswered(pool: pg.Pool, orgId: string, bot: string): Promise<void> {
  const failed: string[] = [];
  for (let i = 0; i < AT_ONCE; i += 1) {
    const at: { id?: string } = {};
    try {
      const more = await withOrgRetry(pool, orgId, async (db) => {
        const row = await nextUnanswered(db, ANSWER_MS, failed);
        at.id = row?.id;
        if (row) await sendUnanswered(db, orgId, bot, row, withoutAnswer);
        return row !== null;
      });
      if (!more) return;
    } catch (err) {
      if (!at.id) throw err;
      failed.push(at.id);
      process.stderr.write(`Диалог ${at.id}: передать диспетчеру без ответа не вышло (${(err as { code?: string }).code ?? (err as Error).name}), повтор через минуту\n`);
    }
  }
}
