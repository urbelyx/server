-- Очередь входящих сообщений жителей (договор 0.45.0, решение владельца 24.12.2026): ядро сначала записывает сообщение, потом разбирает.
-- Только столбцы в channel.events, где раньше лежали одни номера принятых сообщений, и один новый вид сигнала. Новых таблиц и прав нет.
-- Прежняя версия ядра с этой базой работает: её строки сразу получают состояние done, как и все прежние.
alter table channel.events
  -- Само сообщение. Стирается, как только разобрано или закрыто человеком.
  add column payload jsonb,
  add column chat_id text check (length(chat_id) between 1 and 64),
  -- Когда житель написал, по часам мессенджера.
  add column sent_at timestamptz,
  -- new — ждёт разбора; held — слова записаны в разговор и ждут паузы, пока житель дописывает; done — разобрано;
  -- stuck — разобрать не вышло, ждёт человека; closed — человек прочитал.
  add column state text not null default 'done' check (state in ('new', 'held', 'done', 'stuck', 'closed')),
  add column attempts smallint not null default 0 check (attempts >= 0),
  -- Раньше этого времени не брать: идёт разбор или пауза после неудачи.
  add column try_after timestamptz,
  -- Код последней неудачи, без слов жителя. Пусто у new с try_after впереди — разбор идёт прямо сейчас.
  add column error text check (length(error) between 1 and 64),
  add column urgent boolean not null default false,
  add column closed_by uuid,
  add column closed_at timestamptz,
  add constraint events_closer foreign key (org_id, closed_by) references core.people (org_id, id),
  add constraint events_payload check ((payload is null) = (state in ('done', 'closed'))),
  add constraint events_closed check ((state = 'closed') = (closed_at is not null) and (closed_by is null) = (closed_at is null));

-- Неразобранного всегда мало, разобранное сюда не попадает.
create index events_open on channel.events (org_id, channel, chat_id) where state in ('new', 'held', 'stuck');

alter table core.signals drop constraint signals_kind_check;
alter table core.signals add constraint signals_kind_check check (kind in ('emergency', 'overdue', 'not_taken', 'unclassified', 'review',
  'not_accepted', 'needs_manual', 'report_confirm', 'report_review', 'transfer_request', 'transfer_dispute', 'outage_check', 'unparsed'));
