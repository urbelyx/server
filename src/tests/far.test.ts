import { getDefaultAutoSelectFamilyAttemptTimeout } from 'node:net';
import { expect, it } from 'vitest';
import { CONNECT_TRY_MS, waitForFarServers } from '../http/far.ts';

it('далёкому серверу даём две секунды на соединение, а не 250 мс', () => {
  waitForFarServers();
  expect(getDefaultAutoSelectFamilyAttemptTimeout()).toBe(CONNECT_TRY_MS);
});
