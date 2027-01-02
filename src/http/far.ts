// Сколько ждать соединения с одним адресом, если у имени их несколько. По умолчанию Node даёт 250 мс и бросает попытку,
// а до Google отсюда бывает 260–270 мс: обрываются все адреса подряд, и запрос не уходит, хотя связь есть.
import { setDefaultAutoSelectFamilyAttemptTimeout } from 'node:net';

export const CONNECT_TRY_MS = 2000;

/** Вызвать до первого запроса наружу. */
export const waitForFarServers = (): void => setDefaultAutoSelectFamilyAttemptTimeout(CONNECT_TRY_MS);
