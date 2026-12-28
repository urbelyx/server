// Подготовка проверок очереди входящих сообщений: сбой разбора по желанию, время вперёд. Данные выдуманные.
import { lanesIdle, runIncoming } from '../modules/channel/service/incoming.ts';
import { botKit, type BotKit } from '../modules/signals/tests/bot-kit.ts';

/** Слово, на котором заявка не сохраняется, пока сбой включён. */
export const BROKEN = 'сбойное';

export interface QueueKit extends BotKit {
  /** Запись заявок с этим словом ломается: так выглядит ошибка в самой программе. */
  breakTasks: (on: boolean) => Promise<unknown>;
  /** Паузы между попытками прошли, и фоновая проверка сделала свой проход. */
  again: (times?: number) => Promise<void>;
  /** Один проход фоновой проверки до конца. */
  job: () => Promise<void>;
  row: (chat: string) => Promise<{ state: string; attempts: number; error: string | null; urgent: boolean; payload: { text?: string } | null }[]>;
  unparsed: (who?: string) => Promise<{ status: number; body: any }>; // eslint-disable-line @typescript-eslint/no-explicit-any
}

export async function queueKit(name: string): Promise<QueueKit> {
  const b = await botKit(name);
  const { k } = b;
  await k.sql(`create or replace function core.test_break() returns trigger language plpgsql as $$ begin raise exception 'сбой'; end $$`);
  const mend = 'drop trigger if exists test_break on core.tasks; drop trigger if exists test_break on channel.task_messages;';
  await k.sql(mend);
  const job = async () => {
    await runIncoming(k.t.appPool);
    await lanesIdle();
  };
  const again = async (times = 1) => {
    for (let i = 0; i < times; i += 1) {
      await k.sql(`update channel.events set try_after = now() where org_id = $1 and state = 'new'`, [k.orgId]);
      await k.sql(`update channel.dialogs set process_after = now() where org_id = $1 and process_after is not null`, [k.orgId]);
      await job();
    }
  };
  return {
    ...b, again, job,
    breakTasks: (on) => k.sql(on
      ? `${mend} create trigger test_break before insert on core.tasks for each row when (new.description ilike '%${BROKEN}%') execute function core.test_break();
         create trigger test_break before insert on channel.task_messages for each row when (new.text ilike '%${BROKEN}%') execute function core.test_break();`
      : mend),
    row: async (chat) => (await k.sql(
      `select state, attempts, error, urgent, payload from channel.events where org_id = $1 and chat_id = $2 order by received_at`, [k.orgId, chat])).rows,
    unparsed: (who = 'duty') => k.call(who, 'GET', '/resident-messages/unparsed'),
  };
}
