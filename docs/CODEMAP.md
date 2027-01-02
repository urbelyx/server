# Карта кода ядра

Открыть первой, по ней найти файл и место. Изменили файлы — поправьте их строки. Подробные правила — в `README.md` каждого модуля.

## Общее

| Где | Что |
|---|---|
| `src/app.ts` | Сборка сервера: вход, проверка прав по договору, ошибки, подключение модулей. `/health` вход не проверяет |
| `src/main.ts`, `src/shutdown.ts`, `src/config.ts` | Запуск, остановка, окружение |
| `src/http` | Вход запроса (`authenticate.ts`), пределы частоты (`ratelimit.ts`), ошибки (`errors.ts`), ключ операции и база запроса (`context.ts`), отчёт о запросах (`traffic.ts`) |
| `src/db` | Подключение и `withOrg` (`pool.ts`), отдельная попытка внутри общей операции (`apart.ts`), применение миграций |
| `src/jobs` | Работы по расписанию (`scheduler.ts`) и связи между модулями, которые не должны знать друг о друге |
| `src/testing` | Помощники проверок: база (`db.ts`), отключения (`outages.ts`), житель в боте (`resident.ts`) |
| `contract/` | Копия договора, только `npm run contract:sync -- ../api/dist` |
| `migrations/` | Правки базы по номерам |

## Модули (`src/modules`)

| Модуль | За что отвечает |
|---|---|
| `accounts` | карточка жителя (лицевого счёта) и карточка дома |
| `appversion` | обязательное обновление приложения |
| `auth` | вход по логину и паролю; таблицы `auth.credentials`, `auth.sessions`, `auth.login_events` |
| `channel` | канал жителей (бот мессенджера); таблицы `channel.residents`, `channel.events`, `channel.dialogs`, `channel.outbox`, `channel.task_links`, `channel.ai_requests`, `channel.task_messages`, `channel.photos`, `channel.task_ratings` |
| `dangers` | опасности отдельными записями; таблицы `core.danger_kinds`, `core.dangers`, `core.danger_reports` |
| `debts` | долги жителей для директора |
| `hazard` | признаки опасности в тексте |
| `health` | сервер жив |
| `housenow` | что сейчас происходит по адресу |
| `houses` | реестр домов; таблицы `core.houses`, `core.house_links` |
| `integration` | приём от агента подключений |
| `journal` | журнал действий; таблицы `audit.journal` |
| `notices` | оповещения жителям по дому; таблицы `core.house_notices` |
| `orgs` | организации; таблицы `core.organizations` |
| `outages` | единый реестр отключений; таблицы `core.outages`, `core.outage_places`, `core.outage_history` |
| `partners` | другие организации; таблицы `core.partner_orgs`, `core.service_agreements` |
| `people` | сотрудники; таблицы `core.people`, `core.service_members` |
| `push` | уведомления сотрудникам на телефон; таблицы `core.push_devices`, `core.push_handled` |
| `readings` | показания жителей и файл показаний |
| `reference` | справка бота; таблицы `channel.reference_topics` |
| `rights` | кто я и что мне можно |
| `services` | службы и график дежурств; таблицы `core.services`, `core.duty_shifts` |
| `settings` | настройки организации; таблицы `core.org_settings` |
| `signals` | кому сообщить и что делать, если молчат |
| `tasks` | единая задача; таблицы `core.tasks`, `core.task_numbers`, `core.operation_keys`, `core.task_photos`, `core.task_notes`, `core.task_reports`, `core.task_dispatch`, `core.task_offers`, `core.task_handovers`, `core.task_waits`, `core.partner_works`, `core.task_links` |
| `worktypes` | виды работ и сроки; таблицы `core.work_types` |

## tasks: файлы

| Файл | Что | Главное |
|---|---|---|
| `routes/common.ts` | Пустое тело там, где договор разрешает его не присылать. | `opts`, `acting`, `hearRefused`, `hear` |
| `routes/flow.ts` | Действие, которое закрывает заявку, и слова к нему. | `flowRoutes` |
| `routes/handovers.ts` | Передача между службами: просьба, ответ, отзыв, решение диспетчера. | `handoverRoutes` |
| `routes/offers.ts` | Предложение заявок: мои, принять, отказаться; кому предложено; сложность. | `offerRoutes` |
| `routes/partners.ts` | Другая организация: дать контакты, передать обращение или отдать работу по нашей заявке. | `partnerRoutes` |
| `routes/photos.ts` | Фото к задаче. Снимок приходит телом запроса как есть (не формой). | `photoRoutes` |
| `routes/reports.ts` | Отчёты с телефона: приём без потерь, досылка фото, подтверждение и разбор. | `reportRoutes` |
| `routes/split.ts` | Отделить вторую неисправность обращения в свою заявку. | `splitRoutes` |
| `routes/suggestions.ts` | Подсказки помощника (договор 0.24.0). | `suggestionRoutes` |
| `routes/tasks.ts` |  | `tasksRoutes` |
| `service/acceptors.ts` | Кому можно решать по отчёту. | `mayAccept`, `mayReview`, `isInterested`, `acceptorsFor`, `mayRecheck`… |
| `service/access.ts` | Может ли сотрудник действовать с правом над задачей: own — только своя, service — службы, где право действует (rights/positions.ts), org — любая. | `allows`, `ensure`, `canAccept`, `canHandOver`, `handoverServices`… |
| `service/actions.ts` | «Тихая» задача из прошлого — только учёт: в работу её не отдать, отменить можно. | `checkVersion`, `lockSeen`, `lockVisible`, `assign`, `take`… |
| `service/addition.ts` | Житель дописал к заявке, которая ждёт проверки связи с отключением. | `lockForResident`, `recheckAddition`, `dangerInChat` |
| `service/adopt.ts` | Действующие аварии при обновлении ядра. Предыдущая версия считает опасности по журналу, эта — по их записям; переносит само ядро при | `adoptDangers`, `openFormerly`, `adoptOnce`, `adoptAll` |
| `service/call-place.ts` | Оператор внешней системы исправил адрес записи, по которой у нас уже есть заявка: ехать надо по новому адресу, а не по прежнему. | `placeForNew`, `callPlaceChanged` |
| `service/call-text.ts` | Оператор внешней системы исправил текст записи, по которой у нас уже есть заявка. Повторное чтение той же записи ничего не меняет. | `print`, `saidBefore`, `callTextChanged`, `continuedText` |
| `service/classify.ts` | Уточнение темы оператора — заголовок станет «вид работ: уточнение». | `classify`, `classifyByDictionary` |
| `service/danger.ts` | Опасность, о которой сказали по уже созданной заявке: правка, вид работ, житель, исполнитель, причины. Одно правило на все входы. | `dangerOf`, `openKinds`, `noticeDanger`, `markLeft`, `bothDangers`… |
| `service/deliver.ts` | Доставка по настройке службы и организации: кто дежурит, включено ли предложение исполнителям. С причиной «нужен человек» — в очередь, без… | `deliveryOf`, `resumeDispatch` |
| `service/dispatch-rules.ts` | Подбор исполнителей без базы: кто подходит, кто свободен сейчас, когда ближайшая смена, кому предлагать первым. | `isRunning`, `isUrgent`, `outsideDispatch`, `selfTakeBar`, `mergeSpans`… |
| `service/dispatch-run.ts` | Фоновая раздача заявок: раз в несколько секунд по всем организациям (src/jobs/scheduler.ts). | `runDispatchFor`, `runDispatch` |
| `service/dispatch.ts` | Подбор исполнителя: один шаг по заявке — предложить, ждать смену, расширить круг, позвать человека. | `over`, `step`, `switchOff`, `afterAnswer`, `dropUnfit`… |
| `service/edit.ts` | Правка адреса и описания открытой заявки (договор 0.34.0): опечатка диспетчера, житель уточнил адрес. | `addressLine`, `edit`, `applyEdit` |
| `service/emergency.ts` | Всё, что в обращении названо, уже ведёт авария этого дома: тот же вид и точно то же место. Обращение присоединяется к ней: о повторе | `joinPart`, `joinAfterClassify`, `checkEmergency`, `moreReports`, `lockHousesForRecheck`… |
| `service/escalation.ts` | Подбор исполнителя идёт сам — «не взяли» молчит (о неудаче сообщит он), после него отсчёт с первого | `runEscalation` |
| `service/field-rules.ts` | Правила задач по электроэнергии (как в старой системе, docs/debts/power-jobs.md). Чистые функции. | `NOTICE_WAIT_DAYS`, `DUE_DAYS`, `ACTIONS`, `TOPICS`, `OUTCOMES`… |
| `service/field-work.ts` | Выдача задачи по электроэнергии и отметка «внесено в учётную систему» — для модуля долгов. | `createPowerTask`, `markPowerEntered` |
| `service/fingerprint.ts` | Отпечаток содержимого запроса: по нему ядро отличает честный повтор от другого запроса с тем же ключом операции. | `fingerprint` |
| `service/finish.ts` | «Выполнено» из карточки. Пока запрос ждал заявку, работника отключили — работа сама не сдаётся: написанное и снятое | `finish` |
| `service/former.ts` | Что идёт и что закончено, по журналу — теми же правилами, что у предыдущей версии ядра. Без базы и часов. | `openByJournal`, `decidedAfter` |
| `service/from-call.ts` | Задача из обращения внешней системы (звонок, записанный её диспетчером). Правила — в README модуля. | `taskFromCall` |
| `service/from-legacy.ts` | Перенос открытых заявок старой системы ИРКЦ (бот MAX, 28.10–18.11.2026) в задачи ядра. | `LEGACY_SOURCE`, `sibayTime`, `legacyDescription`, `premiseOf`, `legacyNotes`… |
| `service/from-messenger.ts` | Заявка жителя из мессенджера. Вид работ — по словарю тем (подключение messenger, код вида неисправности). | `taskFromMessenger`, `taskBriefs` |
| `service/handover-note.ts` | Записи о передаче в журнал, её сигналы и закрытие просьбы вместе с задачей. | `note`, `signal`, `closeOpen` |
| `service/handover-view.ts` | Передачи между службами для просмотра и фоновая проверка сроков ответа. | `hidePhones`, `one`, `list`, `targets`, `runHandovers` |
| `service/handover.ts` | Передача задачи между службами (решения владельца 23.12): просьба, ответ службы, решение диспетчера. | `ensureMovable`, `request`, `accept`, `decline`, `withdraw`… |
| `service/heard.ts` | Повтор запроса с тем же ключом: о словах из него людей уже звали, когда первый отказ их сохранил (refused-words.ts). | `withHeard`, `wasHeard` |
| `service/history.ts` | Передача и решение об опасности — словами, подбор — код. | `history` |
| `service/image.ts` | Проверка и очистка снимка без сторонних библиотек: вид файла — по первым байтам, сведения о месте съёмки, | `sniff`, `exifOrientation`, `cleanJpeg`, `cleanPng`, `cleanPhoto` |
| `service/insert.ts` | Общее создание задачи для всех источников: ручная, из звонка внешней системы, позже из MAX. | `placeFor`, `placeUnknown`, `notOurs`, `refuseArea`, `resolveService`… |
| `service/left-behind.ts` | У заявки с живой аварией исправили дом: опасность едет с ней, а прежний дом не остаётся без внимания. | `dangerMoved`, `raiseLeftBehind` |
| `service/long-text.ts` | Слова, которые в описание заявки не помещаются: полностью — записью в ходе заявки, описание остаётся в пределах базы. | `fits`, `shorten`, `withLine`, `keepWhole`, `keepCorrection`… |
| `service/lookup.ts` | Задача для действия другого модуля: не видна — 404, нет права — 403. | `taskForAction`, `taskToView` |
| `service/move.ts` | Задача переходит в другую службу: одно место для передачи диспетчером, принятой просьбы и решения спора. | `moveToService` |
| `service/moved.ts` | Задачу передали другому: тому, кто её раньше вёл, — понятный ответ вместо «не найдено». | `notVisible` |
| `service/no-place.ts` | Заявка об опасности, адрес которой житель ещё не назвал (тревога сразу, решение владельца 24.12.2026). Она у диспетчера: | `NO_PLACE`, `noPlace`, `placeLines`, `withoutPlaceLines`, `withMaybe` |
| `service/notes.ts` | Времена телефона нужны оба: по одному не понять, сколько запись ждала. | `phoneTimes`, `writtenAt`, `listNotes`, `addProgress`, `keepNote`… |
| `service/offer-note.ts` | Слова диспетчера для работника, который заявку ещё не принял. Их видят и те, кому заявка не достанется, поэтому | `isPrivate`, `cleanNote`, `setOfferNote` |
| `service/offers-off.ts` | Раздачу предложениями выключили — у организации или у одной службы. Предложения отзываются в той же транзакции, что и | `withdrawSwitchedOff` |
| `service/offers.ts` | Ответ исполнителя на предложение и то, что видит начальник (договор 0.39.0). | `dropMine`, `accept`, `decline`, `offersOfTask`, `complexity` |
| `service/once.ts` | Ответ с адресом, текстом или именами, который к повтору мог стать чужим: вместо него запоминается только keep | `once` |
| `service/open-tasks.ts` | Что исполнитель может взять: предложенное и свободное. Одни и те же условия — для списка и для самого взятия. | `unfitNow`, `ensureSelfTake`, `mine` |
| `service/outage-link.ts` | Обращение во время отключения (решения владельца 23.12): диспетчер подтверждает связь или направляет на ремонт. | `claimOf`, `linkToOutage`, `openQuestion`, `sendToRepair`, `reopenLinked`… |
| `service/outage-move.ts` | У обращения, которое ждёт проверки связи с отключением, исправили адрес, описание или вид работ: прежняя связь могла стать неверной. | `waitsCheck`, `needsRematch`, `rematch` |
| `service/partner-work.ts` | Наш дом, работу делает другая организация (решение владельца 25.12.2026): заявка не закрывается и остаётся у службы. | `giveToPartner`, `endWork` |
| `service/past.ts` | Обращениям больше суток: сами по себе, переехав в другой дом, они «возможной аварией сейчас» не становятся. | `isPast` |
| `service/performers.ts` | Кому можно поручить работу: активный сотрудник службы, чья роль даёт право выполнять (tasks.complete). | `performersOf`, `ensurePerformer` |
| `service/photos.ts` | Снимать и убирать фото можно, пока работа идёт. | `PHOTO_LIMIT`, `PHOTO_MAX_BYTES`, `visibleTask`, `list`, `photoFile`… |
| `service/push-brief.ts` | Сведения о задаче для уведомления сотруднику: без адреса, телефона и текста жителя. | `pushBriefs` |
| `service/reassign.ts` | Передать задачи сотрудника другому: каждая — обычным назначением (право, журнал, уведомление). | `reassign` |
| `service/referral.ts` | Обращение по дому, где ремонт ведём не мы: дать контакты организации или передать ей (решение владельца 23.12.2026). | `refer`, `giveContacts` |
| `service/refused-call.ts` | Запись звонка программа принять не смогла, а агент её второй раз не пришлёт: об этом узнаёт диспетчер. К заявке — пометка | `callRefused` |
| `service/refused-words.ts` | Действие отклонили, а в словах к нему назвали опасность. Отказ в действии слов не отменяет: запись остаётся, людей зовём. | `HEARD`, `HEARD_BEFORE`, `heardBefore`, `keepRefused` |
| `service/replay.ts` | Ответ на повтор операции. Сохранённая заявка — без данных жителя: к повтору её могли передать другому. | `forStore`, `forReplay` |
| `service/report-assignment.ts` | Прежнее назначение по журналу: телефону на слово не верим. | `lastAssignment`, `hasStarted`, `timeline` |
| `service/report-content.ts` | Что работник видел в заявке и что в ней сейчас. Чистые функции, без базы. | `changesSince`, `contentStamp` |
| `service/report-danger.ts` | Опасность в словах отчёта с телефона: текст отчёта, «Сделал другое», заключение, причина отказа. | `isOver`, `lockHouseIfOver`, `lastContinuation`, `reportDanger` |
| `service/report-flow.ts` | Куда идёт отчёт, когда пришли все фото: обычным путём, работнику на подтверждение или ответственному на разбор. | `log`, `holdFor`, `noteOf`, `hold`, `assess`… |
| `service/report-photos.ts` | Досылка фото отчёта. Доступа к самой заявке не нужно: бывший исполнитель досылает снимки только в свой отчёт. | `put`, `file` |
| `service/report-recheck.ts` | Повторная проверка по отчёту отключённого сотрудника: работу смотрит другой исполнитель, дальше — обычная приёмка. | `recheck` |
| `service/report-review.ts` | Разбор отчёта ответственным: забрать у молчащего работника, заключение мастера, принять, не принять. | `lockForReview`, `takeOver`, `addOpinion`, `closesTask`, `accept`… |
| `service/report-signals.ts` | Единственное место, где отчёты просят о напоминаниях. Своих напоминаний здесь нет: сроки, график сотрудника, | `connectSignals`, `askWorker`, `askReviewers`, `stopAsking` |
| `service/report-sweep.ts` | Раз в минуту: отчёт ждёт не того человека. Заявку передали или закрыли, пока работник молчал, — подтверждать | `runReportSweep` |
| `service/report-view.ts` | Как отчёт видят: автор, нынешний исполнитель, ответственные. Бывшему исполнителю данные заявки не отдаются. | `stillOpen`, `allowedActions`, `currentWorkStarted`, `viewOne`, `listOfTask`… |
| `service/reports.ts` | Отчёт о выполнении с телефона: принять всегда, подтвердить работником. Разбор ответственным — report-review.ts. | `lockReport`, `create`, `confirm` |
| `service/resident-place.ts` | Житель уточняет заявку об опасности, которая уже у диспетчера: где это, квартира, телефон. Заявка и сигнал остаются прежними. | `clarifyByResident`, `addLine` |
| `service/rules.ts` | Правила задачи без базы: доставка исполнителю и разрешённые переходы. | `decideDelivery`, `statusRu`, `nextStatus`, `titleWithHint`, `dueAt`… |
| `service/small.ts` | Уменьшенная копия снимка для списков и карточки: JPEG до 480 точек по длинной стороне. | `SMALL_SIDE`, `smallPath`, `makeSmall`, `smallOf` |
| `service/split.ts` | Житель сказал сразу о двух бедах: диспетчер отделяет вторую в свою заявку (решение владельца 25.12.2026). | `split` |
| `service/still-working.ts` | Запрос вошёл, когда человек ещё работал, а выполнился после его отключения: пока ждали заявку, доступ закрыли. | `leftMeanwhile`, `ensureStillWorking` |
| `service/storage.ts` | Файлы снимков — на диске (папка PHOTOS_DIR), не в базе: база остаётся лёгкой, копию файлов делают отдельно. | `photosDir`, `photoPath`, `saveFile`, `readPhotoFile`, `removeFile` |
| `service/suggestions.ts` | Подсказки помощника (галочка организации aiSuggestions, по умолчанию выключена). Как в старой системе: | `listOpen`, `propose`, `decide` |
| `service/tasks.ts` | Когда житель сообщил, если не сейчас. | `create`, `get`, `list`, `counts` |
| `service/transfer.ts` | Передать открытую задачу сразу (другой ЖЭУ, Аварийная, Электрослужба) — диспетчер. Начальник просит службу | `transfer` |
| `service/triage.ts` | Разбор задачи с нераспознанной темой: одна задача — у одного диспетчера. | `checkTriage`, `takeTriage`, `releaseTriage` |
| `service/wait-end.ts` | Чем кончается ожидание, кроме «Продолжить»: действием с заявкой или начавшейся аварией. Утро дня возврата — wait-sweep.ts. | `endedBy`, `settleWait`, `noteEnd`, `dropWaits` |
| `service/wait-sweep.ts` | Утро дня возврата: ожидание кончается само. Здесь же страховка: заявку закрыли или началась авария, а ожидание осталось. | `returnDay`, `runWaits` |
| `service/wait-words.ts` | Ожидание словами: коротко сотруднику в уведомление и жителю в «Мои заявки». | `residentWaitWords`, `briefLine` |
| `service/waits.ts` | Отложить заявку, продлить и продолжить раньше срока. Срок исполнения прежний, просрочка видна; «не взяли» и «просрочено» молчат (signals). | `daysTo`, `setWait`, `resumeWait` |
| `service/workload.ts` | Кому назначить: исполнители службы, дежурные первыми, затем меньше открытых задач, затем по имени. | `workload` |
| `repo/at-house.ts` | Открытые заявки по адресу — для показа рядом с новой: ничего не объединяется и на аварии не влияет. | `openTasksAt`, `todayAt` |
| `repo/attention.ts` | Пометка «сверьте с записью»: внешняя запись, которую программа не приняла (договор, attentionReason). | `markMismatch`, `clearMismatch`, `refusedBefore` |
| `repo/brief.ts` | Краткий вид заявки для исполнителя до принятия: предложенные ему и те, что он может взять сам. | `BRIEF_DETAIL`, `myOffers`, `queueOf`, `briefOf`, `briefTitles` |
| `repo/candidates.ts` | Исполнители службы для подбора: специальности, смены, отсутствия и загрузка — одним запросом на службу. | `workersOf` |
| `repo/classify.ts` | Вид работ и служба заявки после нераспознанной темы. | `setClassification` |
| `repo/counts.ts` | Новые, с исполнителем и без (как отбор status=new). | `countTasks` |
| `repo/dangers.ts` | Опасности глазами заявки: что в ней называли, пометка на ней и её место в аварии. Сами опасности ведёт модуль dangers. | `everNamed`, `dangerState`, `neighbours`, `lockTasks`, `markDanger`… |
| `repo/dispatch.ts` | Строки подбора (core.task_dispatch): одна на заявку, cycle — номер подбора. | `tryLockDispatch`, `lockDispatch`, `closeOfferGate`, `enterOfferGate`, `offersOn`… |
| `repo/emergency.ts` | «Возможная авария»: много обращений по одному дому за короткое время. | `houseRequests`, `lockHouse`, `holdHouseSignals`, `joinSubject`, `joinConfirmed`… |
| `repo/escalation.ts` | Открытые задачи организации с настройками их службы, порциями по номеру записи (after — последняя прошлой порции). | `lockOpenTasks`, `setLevel`, `organizationIds` |
| `repo/field-work.ts` | Задача по электроэнергии (core.task_field_work): что сделать, результат электромонтёра, «внесено в учётную систему». | `FIELD_WORK_JSON`, `fieldWorkOf`, `insertFieldWork`, `saveResult`, `markEntered`… |
| `repo/former-dangers.ts` | Опасности глазами предыдущей версии ядра: отдельных записей у неё нет, она считает их по журналу заявок. По тем же записям журнала | `factsOf`, `alarmed`, `membersOf`, `openReports`, `reportsOf` |
| `repo/handovers.ts` |  | `getHandover`, `lockOpen`, `answeredBefore`, `insertHandover`, `setAnswer`… |
| `repo/house-move.ts` | Перенос задач на другой дом при склейке домов (модуль houses). Меняется только address.houseId. | `moveTasksHouse`, `restoreTasksHouse` |
| `repo/links.ts` | Связанные заявки одного обращения (core.task_links): у отделённой записано, с какой заявки обращение началось. | `LINKED_JSON`, `IS_PART`, `insertLink` |
| `repo/list.ts` | Охват по правам: службы (null — все) и/или «только назначенные мне»; очередь своих служб для «взять себе». | `OPEN_EMERGENCY`, `filters`, `listTasks` |
| `repo/notes.ts` | Записи к задаче (core.task_notes): промежуточные отчёты, отчёты о выполнении, причины возврата. | `insertNote`, `notesOf` |
| `repo/offers.ts` | Предложения заявок исполнителям (core.task_offers). | `insertOffers`, `offersOf`, `offerOf`, `answerOffer`, `withdrawOffers`… |
| `repo/operation-keys.ts` | Действие, предмет и отпечаток содержимого: `complete:<номер>#<sha256>`. | `lockOperation`, `findOperation`, `saveOperation` |
| `repo/outage-link.ts` | Связь обращения с отключением из реестра (core.outages): отметка на самой задаче. | `setLinked`, `linkedTo`, `setRepair`, `setMoved`, `outageTaskCounts`… |
| `repo/partner-works.ts` | Работа другой организации по нашей открытой заявке (core.partner_works): действующая у заявки одна, законченные остаются историей. | `PARTNER_WORK_JSON`, `insertPartnerWork`, `endPartnerWork`, `partnersOfWorks` |
| `repo/photos.ts` | Фото удержанного отчёта видно только в самом отчёте: в общий список оно попадает, когда отчёт принят. | `IN_TASK`, `listPhotos`, `getPhoto`, `countPhotos`, `insertPhoto`… |
| `repo/referrals.ts` | Кому отдано обращение: дали контакты или приняла другая организация (core.partner_referrals). | `insertReferral`, `REFERRAL_JSON`, `EXTERNAL_ROUTE` |
| `repo/reports.ts` | Отчёты с телефона (core.task_reports): каждая версия — своя строка. | `WAITING`, `insertReport`, `getReport`, `latestFor`, `updateReport`… |
| `repo/signal-fields.ts` | Поля задачи о сигналах: опасность, разбор, ожидание приёмки. Имена — подзапросами, как в остальном списке полей. | `SIGNAL_FIELDS` |
| `repo/source-text.ts` | Что ядро уже учло из внешней записи, по которой есть заявка: отпечатки в журнале, самих слов там нет. | `seenSourceText`, `addressEdits`, `placedByStaff`, `setPhone`, `setDescription`… |
| `repo/suggestions.ts` | Подсказки помощника к задачам (core.task_suggestions). | `openSuggestions`, `suggestionForUpdate`, `unclassifiedAfter`, `insertSuggestion`, `closeSuggestion` |
| `repo/tasks.ts` | check — ждёт проверки диспетчером, linked — связь с отключением подтверждена. | `SELECT`, `insertTask`, `getTaskForUpdate`, `getTask`, `getTasks`… |
| `repo/triage.ts` | Кто разбирает задачу; null — никто. Версию задачи не меняет: чужая открытая карточка не устаревает. | `setTriage` |
| `repo/waits.ts` | Ожидание заявки (core.task_waits): действующее у заявки одно, законченные остаются историей. | `WAIT_REASONS`, `WAIT_JSON`, `IS_WAITING`, `insertWait`, `endWait`… |
| `repo/workload.ts` | Что можно делать сейчас: отложенные не в счёт. | `workloadOf` |

## outages: файлы

| Файл | Что | Главное |
|---|---|---|
| `routes/outages.ts` | Действие над записью. Повтор — 409 с самими записями: панель предложит дополнить существующую. | `outagesRoutes` |
| `service/access.ts` | Кто что может с отключением. Права поимённые (core.delegations), здесь — только зона ответственности. | `inZone`, `rightsOf`, `ensureRight`, `viewScope`, `visible` |
| `service/actions.ts` | Подтверждение, изменение сроков, восстановление (полное и по частям) и отмена. | `confirm`, `changeTerms`, `restore`, `cancel` |
| `service/at-house.ts` | Отключения одного адреса — коротко, для показа рядом с заявкой. Связь жалобы с отключением решает не этот показ, а verify.ts. | `outagesAtHouse` |
| `service/duplicates.ts` | Повтор записи: тот же ресурс, то же место, пересекающееся время. Показываем существующую, чтобы её дополнили. | `ensureUnique` |
| `service/known.ts` | Понятны ли в обращении ВСЕ слова. Список поломок никогда не полон, поэтому правило обратное: сразу закрыть отключением можно | `plain`, `PROGRAM_LINES`, `lateLine`, `allKnown`, `courtesy`… |
| `service/links.ts` | Диспетчер подтверждает связь обращений с отключением — по одному или сразу нескольких. | `linkTasks` |
| `service/match.ts` | Есть ли по адресу подтверждённое действующее отключение ресурса. Нужно боту и приёму звонков. | `matches`, `matchOutage` |
| `service/missing.ts` | Каждый названный ресурс — именно тот, которого нет. «Нет холодной воды, а у соседей вода» и «…, вода в доме» состоят из | `onlyMissing` |
| `service/overdue.ts` | Срок прошёл или долго неизвестен: отметить, чтобы ответственный уточнил. Само отключение не завершается никогда. | `runOutageChecks` |
| `service/places.ts` | Места отключения без базы: весь дом, подъезд, стояк. Пересечение (повтор записи) и действие на адрес жителя. | `sameUnit`, `unitsOf`, `intersects`, `partlyRestored`, `fitOf`… |
| `service/read.ts` |  | `list`, `get`, `placeText`, `history` |
| `service/register.ts` | Регистрация, исправление до подтверждения и дополнение отключения. | `checkPeriod`, `placed`, `journal`, `placeRef`, `register`… |
| `service/verify.ts` | Можно ли считать обращение вызванным отключением (решение владельца 23.12.2026). Одно правило для звонков, бота и диспетчера. | `afterLink`, `fitAt`, `covers`, `verify`, `rematchOutage` |
| `service/view.ts` | Отключение наружу: даты, места, обращения и что вошедший может с ним сделать. | `started`, `isOverdue`, `viewsOf` |
| `service/words.ts` | Слова отключения в записи оператора и в словах жителя. Сомнение — в пользу обычной заявки: её точно увидят. | `ownFault`, `saysWholeHouse`, `complaintOf`, `additionOf`, `sumOf`… |
| `repo/list.ts` | Список отключений с отборами и числами вкладок, история, отметка «срок прошёл». | `listOutages`, `openOutagesAt`, `countOutages`, `servicesWithHouses`, `addHistory`… |
| `repo/outages.ts` | Хранение отключений: core.outages и core.outage_places. Склеенный дом читается как главный. | `SELECT`, `withPlaces`, `getOutage`, `openAt`, `lockConfirmed`… |

## signals: файлы

| Файл | Что | Главное |
|---|---|---|
| `routes/signals.ts` | На карточке сигнала адреса, места и имена, а заявка к повтору могла уйти в другую службу: ответ не хранится, повтор читает карточку заново. | `signalsRoutes` |
| `service/actions.ts` | Что делает с сигналом человек: принять, передать дальше, подтвердить аварию или снять пометку. | `accept`, `release`, `confirmEmergency`, `resolveEmergency`, `dismissEmergency`… |
| `service/clock.ts` | Время сигнала: рабочие часы организации и следующий срок. Без базы. | `MINUTE`, `plus`, `isWorkTime`, `nextWorkTime`, `dueAfter`… |
| `service/dangers.ts` | Опасности на карточках сигнала и заявки. Каждая — своя строка со своим номером: снимают их по отдельности. | `cardDangers`, `lastAt`, `taskDangers` |
| `service/deliver.ts` | Сигнал на телефон. Отправка повторяется, пока не уйдёт или пока сигнал кто-то не примет: сбой Firebase его не теряет. | `deliver` |
| `service/digest.ts` | Сводка директору: раз в сутки одно уведомление с числами, сам список — в панели и приложении. | `digest`, `sendDigest` |
| `service/engine.ts` | Ход одного сигнала: ступень за ступенью, пока кто-то не примет; после принятия — проверка, что дело сдвинулось. | `log`, `openAgain`, `advanceSignal` |
| `service/finish.ts` | Аварию заканчивает человек: устранена или не авария. Опасностей может быть несколько — каждая отдельно и с основанием. | `finish` |
| `service/join.ts` | Одна это опасность или несколько, решает человек. Объединённая хранит, с чем её объединили и почему; у разделённой прежние | `mergeDangers`, `splitDanger` |
| `service/moved.ts` | Аварийную заявку передали в другую службу. Порядок не начинается заново, но новая служба узнаёт сразу, даже если сигнал уже | `followMoved` |
| `service/run.ts` | Порций за один запуск: остальное — через несколько секунд, первыми всегда аварии. | `runForOrg`, `runSignals`, `sendSignals` |
| `service/version.ts` | Состав опасности одним отпечатком. Считается из самих записей, а не хранится: забыть его обновить нельзя, и порядок событий в одну | `versionOf`, `versionOfAll`, `stale` |
| `service/view.ts` | Принять может получатель или тот, кто вправе назначать в службе. | `mayAccept`, `list`, `ofAlarms`, `one` |
| `service/who.ts` | Кто сейчас получает сигнал: роль из порядка → люди. Отпуск, больничный, «не на связи» исключают человека; | `wakes`, `find`, `reserve` |
| `service/works.ts` | Работы на карточке сигнала: принял его один человек, а делает другой, и видно должно быть обоих. | `worksFor` |
| `repo/alarms.ts` | Объединить и разделить: какие аварии ведут эти опасности и какие заявки в них входят. | `subjectsOf`, `servicesOfDanger`, `moveTasks`, `regroup`, `recount` |
| `repo/dangers.ts` | Опасности аварийного сигнала: для карточки и для решения человека. | `HELD_BY_SUBJECT`, `lockDangers` |
| `repo/digest.ts` | Кто отвечает за задачу: исполнитель, а нет его — начальники службы. | `overduePart`, `reviewPart`, `unansweredPart`, `claimDay` |
| `repo/groups.ts` | Заявки с живыми сигналами собрали в группу обращений дома или группу распустили. Сигнал идёт за своей заявкой: | `continueEmergency` |
| `repo/list.ts` | Незаконченные; у закончившегося сигнала — пусто. | `listSignals`, `emergenciesOf`, `getSignal` |
| `repo/moved.ts` | Аварийные заявки, сменившие службу или получившие адрес: по журналу, чтобы не важно было, чем их изменили — передачей, видом работ, | `lockMoved`, `dropAcceptance`, `extraRound` |
| `repo/news.ts` | Что нового названо в аварии: кого звать снова и на какой повтор никто не ответил. | `takeNews`, `unansweredSince`, `lastHandsOn`, `answered`, `newsRounds` |
| `repo/recipients.ts` | Когда человека позвали; то же время — `notifiedAt` в списке сигналов. | `addRecipients`, `claimTodo`, `putBack`, `setOutcome`, `isRecipient`… |
| `repo/shifts.ts` | Кто из людей сейчас на смене в любой службе. | `onShift`, `personFree` |
| `repo/signals.ts` | Нет, если сигнал не о задаче. | `insertSignal`, `endSignals`, `endSignal`, `lockSignal`, `lockEmergencies`… |
| `repo/sweep.ts` | Причины сигналов — по состоянию задач. Проверка ищет задачи, о которых сигнала ещё нет, и сигналы, причина которых ушла. | `onHold`, `CAUSES`, `sweep`, `PROGRESS`, `isMoving`… |
| `repo/triage.ts` | Освободить разбор темы: принявший сигнал ушёл или не справился. | `dropTriage`, `groupTasks`, `clearEmergency` |
| `repo/works.ts` | Кто занят делом, о котором сигнал: исполнитель, начало работы, последнее действие. Только для показа: ступени и повторы считает sweep.ts. | `worksOf` |
