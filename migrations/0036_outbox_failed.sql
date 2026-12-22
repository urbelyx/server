-- Неотправленные жителям (договор 0.34.0): к какой заявке сообщение и что его уже отправили повторно. Только добавления.
alter table channel.outbox add column task_id uuid references core.tasks (id);
alter table channel.outbox add column retried_at timestamptz;
create index outbox_failed on channel.outbox (org_id, failed_at desc) where failed_at is not null and retried_at is null;
