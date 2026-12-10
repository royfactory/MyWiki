import { createSmtpMailProvider } from './smtp.js';

// MailProvider (02 §5, NOTI-03). 개발 SMTP → Mailpit(1026), 테스트 memory, 운영 사내 SMTP(08 T5).
// 허용 도메인(LIBRO_MAIL_ALLOWED_DOMAINS) 밖 주소로는 보내지 않는다.

export interface MailMessage {
  to: string;
  subject: string;
  /** 텍스트 메일만 (HTML 메일은 쓰지 않는다) */
  text: string;
}

export interface MailProvider {
  readonly driver: MailDriver;
  send(message: MailMessage): Promise<void>;
  close(): Promise<void>;
}

export type MailDriver = 'smtp' | 'memory';

export interface MailEnv {
  driver: MailDriver;
  smtpUrl?: string | undefined;
  from: string;
  /** 허용 도메인 (소문자). 비어 있으면 어떤 주소로도 보내지 않는다 */
  allowedDomains: string[];
}

export class MailDomainNotAllowedError extends Error {
  constructor(readonly domain: string) {
    super(`허용되지 않은 메일 도메인입니다: ${domain}`);
  }
}

export function createMailProvider(env: MailEnv): MailProvider {
  const inner = (() => {
    switch (env.driver) {
      case 'smtp':
        if (!env.smtpUrl) throw new Error('LIBRO_SMTP_URL이 필요합니다 (LIBRO_MAIL_DRIVER=smtp)');
        return createSmtpMailProvider({ url: env.smtpUrl, from: env.from });
      case 'memory':
        return createMemoryMailProvider();
    }
  })();
  return withAllowedDomains(inner, env.allowedDomains);
}

/** 허용 도메인 검사를 덧씌운다 (D-MAIL01) */
export function withAllowedDomains<T extends MailProvider>(inner: T, allowedDomains: string[]): T {
  const allowed = new Set(allowedDomains.map((d) => d.trim().toLowerCase()).filter(Boolean));
  return Object.assign(Object.create(inner) as T, {
    async send(m: MailMessage) {
      assertMailMessage(m);
      const domain = m.to.split('@').pop()!.toLowerCase();
      if (!allowed.has(domain)) throw new MailDomainNotAllowedError(domain);
      return inner.send(m);
    },
  });
}

export function isMailDomainAllowed(email: string, allowedDomains: string[]): boolean {
  const domain = email.split('@').pop()?.toLowerCase() ?? '';
  return allowedDomains.map((d) => d.toLowerCase()).includes(domain);
}

/** 헤더 주입 방지: 제목·주소에 줄바꿈을 허용하지 않는다 */
export function assertMailMessage(m: MailMessage): void {
  if (/[\r\n]/.test(m.to) || /[\r\n]/.test(m.subject))
    throw new Error('메일 주소·제목에는 줄바꿈을 넣을 수 없습니다');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(m.to)) throw new Error('메일 주소가 올바르지 않습니다');
}

export interface MemoryMailProvider extends MailProvider {
  readonly sent: MailMessage[];
}

export function createMemoryMailProvider(): MemoryMailProvider {
  const sent: MailMessage[] = [];
  return {
    driver: 'memory',
    sent,
    async send(m) {
      assertMailMessage(m);
      sent.push({ ...m });
    },
    async close() {},
  };
}
