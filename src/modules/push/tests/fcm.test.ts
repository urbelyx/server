import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createFcmSender, parseServiceAccount, senderFromEnv } from '../index.ts';

const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const key = { project_id: 'urbelyx-test', client_email: 'push@urbelyx-test.iam.gserviceaccount.com', private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }) };

describe('отправка через FCM', () => {
  it('ключ сервисного аккаунта: неполный — нет отправки; включение только явное', () => {
    expect(parseServiceAccount(JSON.stringify(key))?.projectId).toBe('urbelyx-test');
    expect(parseServiceAccount('{"project_id":"x"}')).toBeNull();
    const file = join(mkdtempSync(join(tmpdir(), 'fcm-')), 'key.json');
    writeFileSync(file, JSON.stringify(key));
    expect(senderFromEnv({ PUSH_FCM_KEY_FILE: file })).toBeNull();
    expect(senderFromEnv({ PUSH_ENABLED: 'true', PUSH_FCM_KEY_FILE: file })).not.toBeNull();
    expect(senderFromEnv({ PUSH_ENABLED: 'true', PUSH_FCM_KEY_FILE: '/нет/такого' })).toBeNull();
  });

  it('один вход на час, сообщение только data, умерший ключ устройства распознаётся', async () => {
    const calls: { url: string; body: string }[] = [];
    const fake = (async (url: string, init: { body: string }) => {
      calls.push({ url, body: init.body });
      if (url.includes('oauth2')) return new Response(JSON.stringify({ access_token: 'at', expires_in: 3600 }));
      if (init.body.includes('gone')) return new Response(JSON.stringify({ error: { status: 'NOT_FOUND', details: [{ errorCode: 'UNREGISTERED' }] } }), { status: 404 });
      return new Response('{}');
    }) as unknown as typeof fetch;
    const s = createFcmSender(parseServiceAccount(JSON.stringify(key))!, fake);
    expect(await s.send({ token: 'ok-token', data: { type: 'assigned' }, highPriority: true, ttlSeconds: 60 })).toEqual({ ok: true });
    expect(await s.send({ token: 'gone-token', data: { type: 'assigned' }, highPriority: false, ttlSeconds: 60 })).toMatchObject({ ok: false, dead: true });
    expect(calls.filter((c) => c.url.includes('oauth2'))).toHaveLength(1);
    const msg = JSON.parse(calls[1]!.body).message;
    expect(msg).toEqual({ token: 'ok-token', data: { type: 'assigned' }, android: { priority: 'HIGH', ttl: '60s' } });
    expect(calls[1]!.url).toBe('https://fcm.googleapis.com/v1/projects/urbelyx-test/messages:send');
  });
});
