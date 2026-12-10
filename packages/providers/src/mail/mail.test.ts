import { describe, expect, it } from 'vitest';
import { createMailProvider, MailDomainNotAllowedError, type MemoryMailProvider } from './index.js';

describe('NOTI-03 메일 허용 도메인 (D-MAIL01)', () => {
  const mk = () =>
    createMailProvider({
      driver: 'memory',
      from: 'x <no-reply@sae-a.test>',
      allowedDomains: ['sae-a.test'],
    }) as MemoryMailProvider;
  it('NOTI-03 허용 도메인은 보내고, 아니면 거부한다', async () => {
    const m = mk();
    await m.send({ to: 'a@sae-a.test', subject: '알림', text: '본문' });
    await expect(
      m.send({ to: 'a@evil.example', subject: '알림', text: '본문' }),
    ).rejects.toBeInstanceOf(MailDomainNotAllowedError);
    expect(m.sent.map((s) => s.to)).toEqual(['a@sae-a.test']);
  });
  it('NOTI-03 제목·주소 줄바꿈(헤더 주입)은 거부한다', async () => {
    await expect(
      mk().send({ to: 'a@sae-a.test', subject: 'x\r\nBcc: b@sae-a.test', text: 'x' }),
    ).rejects.toThrow();
  });
});
