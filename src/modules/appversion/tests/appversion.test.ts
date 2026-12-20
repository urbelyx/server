import { describe, expect, it } from 'vitest';
import { buildApp } from '../../../app.ts';
import { policyFromEnv, updateRequired } from '../index.ts';

const policy = policyFromEnv({
  APP_ANDROID_LATEST_BUILD: '12', APP_ANDROID_MIN_BUILD: '10', APP_ANDROID_LATEST_VERSION: '2.1.0',
  APP_ANDROID_DOWNLOAD_URL: 'https://example.org/app.apk', APP_ANDROID_SHA256: 'a'.repeat(64),
});

describe('обязательное обновление приложения', () => {
  it('сведения из окружения: только https и верная сумма; минимальная не выше последней', () => {
    expect(policy).toMatchObject({ latestBuild: 12, minBuild: 10, latestVersion: '2.1.0', downloadUrl: 'https://example.org/app.apk' });
    const odd = policyFromEnv({ APP_ANDROID_LATEST_BUILD: '3', APP_ANDROID_MIN_BUILD: '9', APP_ANDROID_DOWNLOAD_URL: 'http://x/y', APP_ANDROID_SHA256: 'zz' });
    expect(odd).toEqual({ platform: 'android', latestBuild: 3, minBuild: 3 });
    expect(policyFromEnv({})).toEqual({ platform: 'android', latestBuild: 0, minBuild: 0 });
  });

  it('426 только при заголовке ниже минимальной; без заголовка (панель) и для версии/выхода — нет', () => {
    expect(updateRequired(policy, '9', 'getMe')).toBe(true);
    expect(updateRequired(policy, '10', 'getMe')).toBe(false);
    expect(updateRequired(policy, undefined, 'getMe')).toBe(false);
    expect(updateRequired(policy, '9', 'getAppVersion')).toBe(false);
    expect(updateRequired(policy, '9', 'logout')).toBe(false);
    expect(updateRequired(policyFromEnv({}), '1', 'getMe')).toBe(false);
  });

  it('ядро отвечает 426 с тем, где взять новую версию; /app/version открыт без входа', async () => {
    const app = buildApp({ appVersion: policy, authenticate: async () => null });
    const old = await app.inject({ method: 'GET', url: '/me', headers: { 'x-app-build': '7' } });
    expect(old.statusCode).toBe(426);
    expect(old.json()).toMatchObject({ code: 'app_update_required', update: { latestBuild: 12, downloadUrl: 'https://example.org/app.apk' } });
    const v = await app.inject({ method: 'GET', url: '/app/version', headers: { 'x-app-build': '7' } });
    expect(v.statusCode).toBe(200);
    expect(v.json()).toMatchObject({ latestBuild: 12, minBuild: 10 });
    expect((await app.inject({ method: 'GET', url: '/me' })).statusCode).toBe(401);
    await app.close();
  });
});
