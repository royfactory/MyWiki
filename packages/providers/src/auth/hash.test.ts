import { verify } from '@node-rs/argon2';
import { describe, expect, it } from 'vitest';
import { createDevPasswordAuthProvider, hashPassword } from './index.js';

describe('AUTH-01 비밀번호', () => {
  it('AUTH-01 Argon2id로 해시한다', async () => {
    const h = await hashPassword('libro-dev-1234');
    expect(h.startsWith('$argon2id$')).toBe(true);
    expect(await verify(h, 'libro-dev-1234')).toBe(true);
  });
  it('AUTH-01 없는 계정·비활성 계정·틀린 비밀번호는 모두 null', async () => {
    const h = await hashPassword('pw');
    const rows: Record<
      string,
      { id: string; password_hash: string | null; deactivated_at: Date | null }
    > = {
      'a@x.test': { id: 'a', password_hash: h, deactivated_at: null },
      'b@x.test': { id: 'b', password_hash: h, deactivated_at: new Date() },
    };
    const p = createDevPasswordAuthProvider({
      query: async (_t: string, v?: unknown[]) =>
        ({ rows: rows[v![0] as string] ? [rows[v![0] as string]] : [] }) as never,
    });
    expect(await p.verifyPassword('a@x.test', 'pw')).toEqual({ userId: 'a' });
    expect(await p.verifyPassword('a@x.test', 'nope')).toBeNull();
    expect(await p.verifyPassword('b@x.test', 'pw')).toBeNull();
    expect(await p.verifyPassword('c@x.test', 'pw')).toBeNull();
  });
});

describe('AUTH-02 OIDC 클레임 (oid·tid)', () => {
  const T = '11111111-1111-4111-8111-111111111111';
  it('AUTH-02 Entra는 oid로 식별하고 tid가 설정과 같아야 한다', async () => {
    const { claimsFromIdToken } = await import('./index.js');
    const env = { providerName: 'entra' as const, tenantId: T };
    expect(
      claimsFromIdToken(env, { sub: 's', oid: 'o1', tid: T, email: 'A@sae-a.com', name: '가' }),
    ).toEqual({
      subject: 's',
      oid: 'o1',
      tid: T,
      email: 'a@sae-a.com',
      name: '가',
      groups: [],
      guest: false,
    });
    expect(() =>
      claimsFromIdToken(env, { sub: 's', oid: 'o1', tid: 'other', email: 'a@x' }),
    ).toThrow(/tid/);
    expect(() => claimsFromIdToken(env, { sub: 's', tid: T, email: 'a@x' })).toThrow(/oid/);
    expect(() =>
      claimsFromIdToken({ providerName: 'entra' }, { sub: 's', oid: 'o', email: 'a@x' }),
    ).toThrow(/테넌트/);
    expect(claimsFromIdToken({ providerName: 'mock-oidc' }, { sub: 'm1', email: 'b@x' }).oid).toBe(
      'm1',
    );
  });
});
