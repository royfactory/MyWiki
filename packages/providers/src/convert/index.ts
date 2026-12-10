import { createLocalConvertProvider } from './local.js';

// ConvertProvider (02 §5, IO-02·05): mammoth(docx → HTML), Playwright Chromium(HTML → PDF).
// 문서 JSON 변환(스키마)은 서버 worker가 @libro/editor 스키마로 하고, 이 Provider는 바이너리 형식 변환만 맡는다.

export interface DocxToHtmlResult {
  /** 이미지는 `<img src="libro-image:<index>">` — images[index] */
  html: string;
  images: Array<{ name: string; mime: string; data: Uint8Array }>;
  /** mammoth 경고 (지원하지 않는 스타일·요소) */
  warnings: string[];
}

export interface HtmlToPdfOptions {
  /** 용지 크기·방향·여백은 HTML의 `@page`가 정한다 (preferCSSPageSize). 배율 0.5~2 */
  scale?: number;
  /** 한 건 제한 시간 (기본 120초) */
  timeoutMs?: number;
}

export interface ConvertProvider {
  readonly driver: ConvertDriver;
  docxToHtml(docx: Uint8Array): Promise<DocxToHtmlResult>;
  /** 완성된 HTML 문서 하나 → PDF. 외부 네트워크 요청은 막는다(이미지·글꼴은 data URL로 넣는다) */
  htmlToPdf(html: string, opts?: HtmlToPdfOptions): Promise<Uint8Array>;
  /** 브라우저 종료 */
  close(): Promise<void>;
}

export type ConvertDriver = 'local';

export interface ConvertEnv {
  driver: ConvertDriver;
  /** 동시 PDF 렌더 수 (worker 프로세스당) */
  pdfConcurrency?: number;
  pdfTimeoutMs?: number;
  /** Chromium 샌드박스 (M5 보안 M-2). 운영 기본 true — 컨테이너가 user namespace·seccomp를 허용해야 한다(08) */
  chromiumSandbox?: boolean;
}

export function createConvertProvider(env: ConvertEnv): ConvertProvider {
  switch (env.driver) {
    case 'local':
      return createLocalConvertProvider(env);
  }
}

/** 시간 초과 (PDF 렌더) */
export class ConvertTimeoutError extends Error {
  constructor() {
    super('convert timeout');
    this.name = 'ConvertTimeoutError';
  }
}
