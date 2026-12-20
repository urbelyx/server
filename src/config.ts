// Настройки берутся только из окружения. Значения секретов не пишутся в журнал.
export interface Config {
  host: string;
  port: number;
  databaseUrl: string | null;
  version: string;
  /** Каким прокси верить в X-Forwarded-For: адреса или сети через запятую. Пусто — никому. */
  trustProxy: string | false;
}

function readPort(raw: string | undefined): number {
  const port = Number(raw ?? 3000);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new Error('PORT должен быть числом от 1 до 65535');
  }
  return port;
}

export function readConfig(env: NodeJS.ProcessEnv = process.env): Config {
  return {
    host: env.HOST ?? '0.0.0.0',
    port: readPort(env.PORT),
    databaseUrl: env.DATABASE_URL ?? null,
    version: env.APP_VERSION ?? 'dev',
    trustProxy: env.TRUST_PROXY?.trim() || false,
  };
}
