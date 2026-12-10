import mammoth from 'mammoth';
import type { Browser } from 'playwright';
import {
  ConvertTimeoutError,
  type ConvertEnv,
  type ConvertProvider,
  type DocxToHtmlResult,
  type HtmlToPdfOptions,
} from './index.js';

// mammoth + Playwright Chromium. 브라우저는 처음 쓸 때 띄우고 재사용, 렌더마다 새 컨텍스트(JS 끔, 네트워크 차단).

/** mammoth 스타일 맵: 밑줄 유지(기본은 버림), 제목 스타일 */
const STYLE_MAP = [
  'u => u',
  'strike => s',
  "p[style-name='Title'] => h1:fresh",
  "p[style-name='Subtitle'] => h2:fresh",
];

class Semaphore {
  private queue: Array<() => void> = [];
  private active = 0;
  constructor(private readonly max: number) {}
  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.active >= this.max) await new Promise<void>((r) => this.queue.push(r));
    this.active++;
    try {
      return await fn();
    } finally {
      this.active--;
      this.queue.shift()?.();
    }
  }
}

export function createLocalConvertProvider(env: ConvertEnv): ConvertProvider {
  const sem = new Semaphore(Math.max(1, env.pdfConcurrency ?? 2));
  let browser: Promise<Browser> | null = null;
  const getBrowser = (): Promise<Browser> => {
    browser ??= import('playwright').then(({ chromium }) =>
      chromium.launch({
        chromiumSandbox: env.chromiumSandbox ?? false,
        args: ['--disable-dev-shm-usage'],
      }),
    );
    return browser.then(async (b): Promise<Browser> => {
      if (b.isConnected()) return b;
      browser = null;
      return getBrowser();
    });
  };

  return {
    driver: 'local',

    async docxToHtml(docx: Uint8Array): Promise<DocxToHtmlResult> {
      const images: DocxToHtmlResult['images'] = [];
      const r = await mammoth.convertToHtml(
        { buffer: Buffer.from(docx) },
        {
          styleMap: STYLE_MAP,
          convertImage: mammoth.images.imgElement(async (img) => {
            const data = await img.readAsBuffer();
            const i = images.length;
            images.push({
              name: `image-${i + 1}`,
              mime: img.contentType,
              data: new Uint8Array(data),
            });
            return { src: `libro-image:${i}` };
          }),
        },
      );
      return {
        html: r.value,
        images,
        warnings: r.messages.map((m) => `${m.type}: ${m.message}`.slice(0, 300)),
      };
    },

    htmlToPdf(html: string, opts: HtmlToPdfOptions = {}): Promise<Uint8Array> {
      const timeoutMs = opts.timeoutMs ?? env.pdfTimeoutMs ?? 120_000;
      return sem.run(async () => {
        const b = await getBrowser();
        const ctx = await b.newContext({ javaScriptEnabled: false, offline: true });
        let timer: NodeJS.Timeout | undefined;
        try {
          const work = (async () => {
            const page = await ctx.newPage();
            // data: 외의 요청은 모두 막는다 (문서 안 주소로 바깥에 닿지 않게)
            await page.route('**/*', (route) => route.abort());
            await page.setContent(html, { waitUntil: 'load', timeout: timeoutMs });
            await page.evaluate('document.fonts.ready.then(() => true)');
            return page.pdf({
              preferCSSPageSize: true,
              printBackground: true,
              scale: Math.min(2, Math.max(0.5, opts.scale ?? 1)),
              timeout: timeoutMs,
            } as never);
          })();
          const timeout = new Promise<never>((_, rej) => {
            timer = setTimeout(() => rej(new ConvertTimeoutError()), timeoutMs);
          });
          const pdf = await Promise.race([work, timeout]);
          return new Uint8Array(pdf);
        } finally {
          clearTimeout(timer);
          await ctx.close().catch(() => {});
        }
      });
    },

    async close() {
      const b = browser;
      browser = null;
      if (b) await (await b.catch(() => null))?.close().catch(() => {});
    },
  };
}
