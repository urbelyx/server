// Версии приложения: последняя и минимальная сборка (versionCode). Задаются при выпуске в окружении сервера —
// выпуск приложения и так идёт вместе с обновлением сервера. Сборки ниже минимальной получают 426 на любой запрос.
export interface AppVersion {
  platform: 'android';
  latestBuild: number;
  latestVersion?: string;
  minBuild: number;
  downloadUrl?: string;
  sha256?: string;
  sizeBytes?: number;
  notes?: string;
}

const int = (raw: string | undefined) => {
  const n = Number(raw ?? 0);
  return Number.isInteger(n) && n >= 0 ? n : 0;
};

export function policyFromEnv(env: NodeJS.ProcessEnv = process.env): AppVersion {
  const url = env.APP_ANDROID_DOWNLOAD_URL?.trim();
  const sha = env.APP_ANDROID_SHA256?.trim().toLowerCase();
  const latestBuild = int(env.APP_ANDROID_LATEST_BUILD);
  return {
    platform: 'android',
    latestBuild,
    // Минимальная не может быть выше последней: иначе обновиться было бы некуда.
    minBuild: Math.min(int(env.APP_ANDROID_MIN_BUILD), latestBuild),
    ...(env.APP_ANDROID_LATEST_VERSION ? { latestVersion: env.APP_ANDROID_LATEST_VERSION.trim().slice(0, 40) } : {}),
    ...(url && /^https:\/\/[^\s]+$/.test(url) ? { downloadUrl: url } : {}),
    ...(sha && /^[a-f0-9]{64}$/.test(sha) ? { sha256: sha } : {}),
    ...(int(env.APP_ANDROID_SIZE_BYTES) > 0 ? { sizeBytes: int(env.APP_ANDROID_SIZE_BYTES) } : {}),
    ...(env.APP_ANDROID_NOTES ? { notes: env.APP_ANDROID_NOTES.slice(0, 2000) } : {}),
  };
}

/** Запросы, которые обслуживаются и у устаревшей сборки: узнать версию, проверить сервер, выйти. */
const ALWAYS = new Set(['getAppVersion', 'getHealth', 'logout', 'unregisterDevice']);

/** Нужен ли отказ 426: заголовок X-App-Build есть и ниже минимальной сборки. Без заголовка (панель) — нет. */
export function updateRequired(policy: AppVersion, header: string | string[] | undefined, operationId?: string): boolean {
  if (policy.minBuild === 0 || typeof header !== 'string' || (operationId && ALWAYS.has(operationId))) return false;
  const build = Number(header.trim());
  return Number.isInteger(build) && build >= 0 && build < policy.minBuild;
}
