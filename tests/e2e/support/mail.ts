// 개발 Mailpit(8026) 조회 — 받는 주소로 거른다(읽기 전용, 다른 메일은 건드리지 않는다)
const MP = process.env.LIBRO_E2E_MAILPIT_API ?? 'http://localhost:8026/api/v1';
export interface MailSummary {
  ID: string;
  From: { Name: string; Address: string };
  To: Array<{ Address: string }>;
  Subject: string;
  Created: string;
}
export async function mailsTo(address: string, since: Date): Promise<MailSummary[]> {
  const r = await fetch(`${MP}/search?query=${encodeURIComponent(`to:"${address}"`)}&limit=50`);
  if (!r.ok) throw new Error(`mailpit ${r.status}`);
  const j = (await r.json()) as { messages: MailSummary[] };
  // 개발 서버가 보낸 메일과 섞이지 않게 e2e 발신자 이름(LIBRO_MAIL_FROM)으로 거른다
  return j.messages.filter((m) => new Date(m.Created) >= since && /E2E/.test(m.From?.Name ?? ''));
}
export async function mailBody(
  id: string,
): Promise<{ Text: string; HTML: string; Subject: string }> {
  return (await fetch(`${MP}/message/${id}`)).json() as any;
}
