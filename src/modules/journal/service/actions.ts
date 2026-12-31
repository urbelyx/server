// Все действия журнала. Нет в списке — код не собирается: record() принимает только эти имена.
// Новому действию сначала нужны слова в панели (urbelyx/web, src/features/journal/words.ts) и в приложении (JournalTexts.kt):
// без слов человек увидит в «Журнале» общую фразу. Слова панели сверяет scripts/check-journal-words.mjs.
export const JOURNAL_ACTIONS = [
  'absences.created', 'absences.updated', 'absences.deleted',
  'accounts.card_opened', 'accounts.link_confirmed', 'accounts.link_rejected', 'accounts.link_revoked',
  'agreements.created', 'agreements.ended', 'ai.budget_changed', 'ai.warned',
  'auth.login', 'auth.login_failed', 'auth.login_requested', 'auth.login_approved', 'auth.login_denied', 'auth.login_code_issued',
  'auth.password_changed', 'auth.credentials_set', 'auth.session_ended', 'auth.sessions_ended', 'auth.test_session_issued',
  'auth.device_pending', 'auth.device_approved', 'auth.device_removed',
  'auth.second_factor_enabled', 'auth.second_factor_disabled', 'auth.second_factor_reset', 'auth.agent_key_issued', 'auth.agent_key_revoked',
  'channel.close', 'channel.retry', 'channel.house_chat_updated',
  'delegations.created', 'delegations.ended', 'standins.created', 'standins.ended', 'standins.order',
  'duty.created', 'duty.deleted', 'duty.planned', 'duty.unplanned', 'duty.moved_away',
  'houses.owner', 'houses.services', 'houses.merged', 'houses.merge_undone',
  'integration.topic_codes', 'integration.route_codes', 'integration.topic_hints', 'integration.topic_hints_timeout', 'integration.calls_rejected',
  'notices.created', 'org.created',
  'outages.registered', 'outages.updated', 'outages.places_added', 'outages.confirmed', 'outages.terms', 'outages.restored',
  'outages.finished', 'outages.cancelled', 'outages.overdue', 'outages.tasks_linked',
  'partners.created', 'partners.updated',
  'people.created', 'people.updated', 'people.availability', 'people.specialties', 'people.unlock', 'people.push_test',
  'people.messenger_linked', 'people.messenger_unlinked', 'people.messenger_tested',
  'readings.accepted', 'readings.rejected', 'readings.export_built', 'readings.export_downloaded', 'readings.export_checked', 'readings.export_discarded',
  'reference.saved', 'services.created', 'services.updated', 'settings.updated', 'worktypes.created', 'worktypes.updated',
  'signals.digest', 'signals.step', 'signals.no_progress', 'signals.moved', 'signals.worse', 'signals.accepted', 'signals.handover', 'signals.released',
  'signals.emergency_confirmed', 'signals.emergency_resolved', 'signals.emergency_dismissed', 'signals.danger_resolved', 'signals.danger_dismissed',
  'tasks.created', 'tasks.edit', 'tasks.note', 'tasks.classify', 'tasks.complexity', 'tasks.split', 'tasks.escalated',
  'tasks.assign', 'tasks.take', 'tasks.start', 'tasks.complete', 'tasks.confirm', 'tasks.return', 'tasks.resolve', 'tasks.cancel',
  'tasks.referral', 'tasks.transfer', 'tasks.wait', 'tasks.wait_ended', 'tasks.photo_added', 'tasks.photo_removed',
  'tasks.triage', 'tasks.triage_release', 'tasks.ai_suggested', 'tasks.ai_decided', 'tasks.partner_work', 'tasks.partner_work_ended',
  'tasks.offered', 'tasks.offer_declined', 'tasks.offer_note', 'tasks.offers_closed', 'tasks.dispatch_alerted', 'tasks.dispatch_waiting',
  'tasks.handover_requested', 'tasks.handover_declined', 'tasks.handover_withdrawn', 'tasks.handover_kept', 'tasks.handover_dispute',
  'tasks.handover_closed', 'tasks.handover_emergency', 'tasks.handover_worker',
  'tasks.outage_link', 'tasks.outage_check', 'tasks.outage_repair', 'tasks.outage_off',
  'tasks.report_received', 'tasks.report_replaced', 'tasks.report_held', 'tasks.report_confirmed', 'tasks.report_other_work', 'tasks.report_taken',
  'tasks.report_opinion', 'tasks.report_accepted', 'tasks.report_rejected', 'tasks.report_recheck', 'tasks.report_moved',
  'tasks.resident_message', 'tasks.resident_reply', 'tasks.resident_rated',
  'tasks.signal_accepted', 'tasks.signal_handover', 'tasks.signal_released',
  'tasks.possible_emergency', 'tasks.emergency_joined', 'tasks.emergency_confirmed', 'tasks.emergency_resolved', 'tasks.emergency_dismissed',
  'tasks.danger_resolved', 'tasks.danger_dismissed', 'tasks.danger_split', 'tasks.dangers_merged',
] as const;

export type JournalAction = (typeof JOURNAL_ACTIONS)[number];
/** Действия раздела без его имени: `JournalStep<'tasks.handover_'>` — requested, declined и другие. */
export type JournalStep<P extends string> = JournalAction extends infer A ? (A extends `${P}${infer S}` ? S : never) : never;
