import { execFileSync } from 'node:child_process';
import { test as base, expect } from '@playwright/test';

// 모든 테스트가 127.0.0.1에서 로그인하므로 IP 로그인 한도(분당 30)를 테스트마다 비운다.
// e2e 전용 redis(sae-a-libro-e2e-redis)만 만진다. 이메일 잠금 키(rl:login-email:*)는 건드리지 않는다.
export const E2E_REDIS = process.env.LIBRO_E2E_REDIS_CONTAINER ?? 'sae-a-libro-e2e-redis';
export function redisCli(...args: string[]) {
  return execFileSync('docker', ['exec', E2E_REDIS, 'redis-cli', ...args], {
    encoding: 'utf8',
  }).trim();
}
export function resetLoginIpLimit() {
  const keys = redisCli('--scan', '--pattern', 'rl:login-ip:*').split('\n').filter(Boolean);
  if (keys.length) redisCli('DEL', ...keys);
}
export const E2E_PG = process.env.LIBRO_E2E_PG_CONTAINER ?? 'sae-a-libro-e2e-pg';
/** e2e DB 읽기 전용 확인용(검증에만 쓴다) */
export function psql(sql: string): string {
  return execFileSync(
    'docker',
    ['exec', E2E_PG, 'psql', '-U', 'libro', '-d', 'libro', '-At', '-c', sql],
    { encoding: 'utf8' },
  ).trim();
}

export const test = base.extend<{ _limits: void }>({
  _limits: [
    // eslint-disable-next-line no-empty-pattern -- Playwright 픽스처는 첫 인자를 구조 분해해야 한다
    async ({}, use) => {
      resetLoginIpLimit();
      await use();
    },
    { auto: true },
  ],
});
export { expect };
