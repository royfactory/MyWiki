import { hash, verify } from '@node-rs/argon2';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import type { SqlQueryable } from '../sql.js';

// AuthProvider (02 §5, 04 §8.1). dev: 시드 이메일+비밀번호(Argon2id, LIBRO_DEV_LOGIN=true일 때만),
// oidc: Entra ID(08 T1) / 개발 mock-oauth2-server(9180). 세션 발급은 서버 공용 로직이 한다.

export type AuthDriver = 'dev' | 'oidc';

export interface PasswordAuthProvider {
  readonly driver: 'dev';
  /**
   * 맞으면 userId, 아니면 null. 계정이 없거나 비밀번호가 없어도 같은 시간이 걸리게 더미 해시로 검증한다
   * (계정 열거 방지). 잠금·Rate limit은 서버가 Redis로 먼저 판단한다
   */
  verifyPassword(email: string, password: string): Promise<{ userId: string } | null>;
}

/** 비밀번호 해시 (Argon2id, @node-rs/argon2 기본 알고리즘) */
export const hashPassword = (password: string) => hash(password);

export function createDevPasswordAuthProvider(db: SqlQueryable): PasswordAuthProvider {
  let dummy: Promise<string> | undefined;
  const dummyHash = () => (dummy ??= hash('libro-dummy-password-for-timing'));
  return {
    driver: 'dev',
    async verifyPassword(email, password) {
      const { rows } = await db.query<{
        id: string;
        password_hash: string | null;
        deactivated_at: Date | null;
      }>('SELECT id, password_hash, deactivated_at FROM users WHERE email = $1', [email]);
      const u = rows[0];
      const usable = !!u?.password_hash && !u.deactivated_at;
      const ok = await verify(usable ? u!.password_hash! : await dummyHash(), password).catch(
        () => false,
      );
      return usable && ok ? { userId: u!.id } : null;
    },
  };
}

// ── OIDC (AUTH-02) ─────────────────────────────────────────

export interface OidcClaims {
  /** id_token sub */
  subject: string;
  /**
   * 사용자 식별 키 (AUTH-02). Entra는 `oid`(테넌트 안에서 불변), mock-oidc는 sub.
   * 계정 연결은 이 값으로만 한다. 이메일은 최초 연결에만 쓴다
   */
  oid: string;
  /** Entra 테넌트 ID (`tid`). mock-oidc는 null일 수 있다 */
  tid: string | null;
  email: string;
  name: string;
  /** Entra `groups` 클레임 (그룹 객체 ID). 개수 초과(_claim_names)면 null = 알 수 없음 */
  groups: string[] | null;
  /** 게스트(B2B) 계정 — Entra `acct`=1, `userType`=Guest, 또는 외부 IdP(`idp`) */
  guest: boolean;
}

export interface OidcAuthProvider {
  readonly driver: 'oidc';
  /** auth_identities.provider */
  readonly providerName: 'entra' | 'mock-oidc';
  authorizationUrl(o: {
    state: string;
    nonce: string;
    redirectUri: string;
    codeChallenge: string;
  }): Promise<string>;
  exchangeCode(o: {
    code: string;
    redirectUri: string;
    nonce: string;
    codeVerifier: string;
  }): Promise<OidcClaims>;
}

export interface OidcEnv {
  issuer: string;
  clientId: string;
  clientSecret: string;
  providerName: 'entra' | 'mock-oidc';
  /** Entra 테넌트 ID. 지정하면 id_token `tid`가 같아야 한다 (entra는 필수) */
  tenantId?: string | undefined;
  /** id_token 시계 오차 허용(초) */
  clockToleranceSec?: number;
}

interface Discovery {
  authorization_endpoint: string;
  token_endpoint: string;
  jwks_uri: string;
  issuer: string;
}

/** id_token 클레임 → OidcClaims (oid·tid 검증). exchangeCode와 테스트가 같이 쓴다 */
export function claimsFromIdToken(
  env: Pick<OidcEnv, 'providerName' | 'tenantId'>,
  payload: Record<string, unknown>,
): OidcClaims {
  const email = String(payload.email ?? payload.preferred_username ?? '').toLowerCase();
  if (typeof payload.sub !== 'string' || !email)
    throw new Error('OIDC 클레임이 부족합니다 (sub, email)');
  const tid = typeof payload.tid === 'string' ? payload.tid : null;
  if (env.providerName === 'entra') {
    if (typeof payload.oid !== 'string' || !payload.oid)
      throw new Error('Entra id_token에 oid가 없습니다');
    if (!env.tenantId)
      throw new Error('Entra 테넌트 ID가 설정되지 않았습니다 (LIBRO_AUTH_OIDC_TENANT_ID)');
  }
  if (env.tenantId && tid !== env.tenantId) throw new Error('OIDC 테넌트(tid)가 맞지 않습니다');
  const names = payload._claim_names as Record<string, unknown> | undefined;
  const groups = Array.isArray(payload.groups)
    ? payload.groups.filter((g): g is string => typeof g === 'string')
    : names && 'groups' in names
      ? null
      : [];
  const guest =
    Number(payload.acct) === 1 ||
    String(payload.userType ?? '').toLowerCase() === 'guest' ||
    (env.providerName === 'entra' && typeof payload.idp === 'string' && payload.idp !== '');
  return {
    subject: payload.sub,
    oid: env.providerName === 'entra' ? String(payload.oid) : payload.sub,
    tid,
    email,
    name: String(payload.name ?? email),
    groups,
    guest,
  };
}

/** 최소 OIDC Authorization Code + PKCE 클라이언트 (jose로 id_token 검증) */
export function createOidcAuthProvider(env: OidcEnv): OidcAuthProvider {
  let discovery: Promise<Discovery> | undefined;
  const discover = () =>
    (discovery ??= fetch(`${env.issuer.replace(/\/$/, '')}/.well-known/openid-configuration`).then(
      async (r) => {
        if (!r.ok) {
          discovery = undefined;
          throw new Error(`OIDC discovery 실패: ${r.status}`);
        }
        return (await r.json()) as Discovery;
      },
    ));
  let jwks: ReturnType<typeof createRemoteJWKSet> | undefined;
  return {
    driver: 'oidc',
    providerName: env.providerName,
    async authorizationUrl(o) {
      const d = await discover();
      const u = new URL(d.authorization_endpoint);
      u.searchParams.set('response_type', 'code');
      u.searchParams.set('client_id', env.clientId);
      u.searchParams.set('redirect_uri', o.redirectUri);
      u.searchParams.set('scope', 'openid email profile');
      u.searchParams.set('state', o.state);
      u.searchParams.set('nonce', o.nonce);
      u.searchParams.set('code_challenge', o.codeChallenge);
      u.searchParams.set('code_challenge_method', 'S256');
      return u.toString();
    },
    async exchangeCode(o) {
      const d = await discover();
      const r = await fetch(d.token_endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code: o.code,
          redirect_uri: o.redirectUri,
          client_id: env.clientId,
          client_secret: env.clientSecret,
          code_verifier: o.codeVerifier,
        }),
      });
      if (!r.ok) throw new Error(`OIDC token 교환 실패: ${r.status}`);
      const body = (await r.json()) as { id_token?: string };
      if (!body.id_token) throw new Error('OIDC 응답에 id_token이 없습니다');
      jwks ??= createRemoteJWKSet(new URL(d.jwks_uri));
      const { payload } = await jwtVerify(body.id_token, jwks, {
        issuer: d.issuer,
        audience: env.clientId,
        clockTolerance: env.clockToleranceSec ?? 30,
      });
      if (payload.nonce !== o.nonce) throw new Error('OIDC nonce가 맞지 않습니다');
      return claimsFromIdToken(env, payload as Record<string, unknown>);
    },
  };
}
