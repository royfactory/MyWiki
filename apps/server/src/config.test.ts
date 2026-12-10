import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from './config.js';

/** .env.example 그대로 (개발 값) */
const devEnv = (): NodeJS.ProcessEnv => {
  const env: NodeJS.ProcessEnv = {};
  for (const line of readFileSync(new URL('../../../.env.example', import.meta.url), 'utf8').split(
    '\n',
  )) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (m) env[m[1]!] = m[2]!.replace(/^"(.*)"$/, '$1');
  }
  return env;
};

const prodEnv = (): NodeJS.ProcessEnv => ({
  NODE_ENV: 'production',
  LIBRO_DATABASE_URL: 'postgres://app:strong-pw@db.internal:5432/libro',
  LIBRO_REDIS_URL: 'redis://redis.internal:6379',
  LIBRO_JWT_SECRET: 'prod-jwt-secret-prod-jwt-secret-prod-jwt-01',
  LIBRO_INTERNAL_TOKEN: 'prod-internal-token-prod-internal-token-0123',
  LIBRO_WEB_ORIGIN: 'https://libro.sae-a.com',
  LIBRO_PUBLIC_APP_URL: 'https://libro.sae-a.com/',
  LIBRO_S3_ENDPOINT: 'https://s3.sae-a.com',
  LIBRO_S3_BUCKET: 'libro-prod',
  LIBRO_S3_ACCESS_KEY: 'AKIAPROD',
  LIBRO_S3_SECRET_KEY: 'prod-secret',
  LIBRO_SMTP_URL: 'smtp://relay.sae-a.com:25',
  LIBRO_MAIL_FROM: '세아리브로 <no-reply@sae-a.com>',
  LIBRO_MAIL_ALLOWED_DOMAINS: 'sae-a.com',
});

describe('AUTH-01 · ADM-05 설정', () => {
  it('AUTH-01 .env.example(개발 값)으로 기동하고 더미 로그인이 켜진다', () => {
    const c = loadConfig(devEnv());
    expect(c.LIBRO_DEV_LOGIN).toBe(true);
    expect(c.LIBRO_API_PORT).toBe(4200);
    expect(c.LIBRO_COLLAB_PORT).toBe(4203);
    expect(c.basePrefixes).toEqual(['/code/ports/5280/']);
    expect(c.allowedOrigins).toEqual(['http://localhost:5273']);
  });
  it('AUTH-01 운영 설정에서 더미 로그인을 켜면 기동을 거부한다', () => {
    expect(() => loadConfig({ ...prodEnv(), LIBRO_DEV_LOGIN: 'true' })).toThrow(/LIBRO_DEV_LOGIN/);
  });
  it('ADM-05 운영에서 개발용 비밀값·http origin·추가 origin이면 기동을 거부하고, 올바른 값이면 기동한다', () => {
    expect(loadConfig(prodEnv()).LIBRO_COOKIE_SECURE).toBe(true);
    const bad = {
      ...devEnv(),
      NODE_ENV: 'production',
      LIBRO_DEV_LOGIN: 'false',
      LIBRO_EXTRA_WEB_ORIGINS: 'https://x.cloudfront.net',
    };
    let msg = '';
    try {
      loadConfig(bad);
    } catch (e) {
      expect(e).toBeInstanceOf(ConfigError);
      msg = (e as Error).message;
    }
    for (const k of [
      'LIBRO_JWT_SECRET',
      'LIBRO_INTERNAL_TOKEN',
      'LIBRO_S3_SECRET_KEY',
      'LIBRO_WEB_ORIGIN',
      'LIBRO_COOKIE_SECURE',
      'LIBRO_EXTRA_WEB_ORIGINS',
      'LIBRO_DATABASE_URL',
    ])
      expect(msg).toContain(k);
  });
  it('UX-08 CORS·쿠키 origin은 LIBRO_WEB_ORIGIN + LIBRO_EXTRA_WEB_ORIGINS', () => {
    const c = loadConfig({
      ...devEnv(),
      LIBRO_EXTRA_WEB_ORIGINS: 'https://a.cloudfront.net, https://b.example',
    });
    expect(c.allowedOrigins).toEqual([
      'http://localhost:5273',
      'https://a.cloudfront.net',
      'https://b.example',
    ]);
  });
});

describe('QA2 N2 메일·내보내기 절대 링크의 앱 주소', () => {
  it('NOTI-03 LIBRO_PUBLIC_APP_URL이 있으면 그것(끝 / 보정), 없으면 WEB_ORIGIN + PROXIED_BASE_PATH, 그것도 없으면 BASE_PATH', () => {
    const base = { ...devEnv(), LIBRO_PUBLIC_APP_URL: '' };
    expect(
      loadConfig({ ...base, LIBRO_PUBLIC_APP_URL: 'https://host.example/code/ports/5280' })
        .publicAppUrl,
    ).toBe('https://host.example/code/ports/5280/');
    expect(loadConfig(base).publicAppUrl).toBe('http://localhost:5273/code/ports/5280/');
    expect(
      loadConfig({ ...base, LIBRO_PROXIED_BASE_PATH: '', LIBRO_BASE_PATH: '/wiki/' }).publicAppUrl,
    ).toBe('http://localhost:5273/wiki/');
    // 개발 .env.example은 사용자 화면 주소
    expect(loadConfig(devEnv()).publicAppUrl).toBe(
      'https://d1pudha88n2har.cloudfront.net/code/ports/5280/',
    );
  });
  it('NOTI-03 운영에서는 LIBRO_PUBLIC_APP_URL이 필수이고 https여야 한다', () => {
    const { LIBRO_PUBLIC_APP_URL: _omit, ...noUrl } = prodEnv();
    void _omit;
    expect(() => loadConfig(noUrl)).toThrow(/LIBRO_PUBLIC_APP_URL/);
    expect(() =>
      loadConfig({ ...prodEnv(), LIBRO_PUBLIC_APP_URL: 'http://libro.sae-a.com/' }),
    ).toThrow(/LIBRO_PUBLIC_APP_URL/);
    expect(loadConfig(prodEnv()).publicAppUrl).toBe('https://libro.sae-a.com/');
  });
});
