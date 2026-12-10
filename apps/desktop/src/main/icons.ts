// 앱 아이콘·작업 표시줄 뱃지를 코드로 그린다 (06 §6). Electron에 의존하지 않는 순수 함수다(세아위브 icons.ts 구조).
//
// ⚠ 임시 아이콘: 회사 심볼 원본 SVG가 아직 없다(06 §0.3, 08 T3, packages/ui/assets/brand/ 비어 있음).
//   지금은 웹 BrandSymbol(apps/web/src/app/BrandSymbol.tsx)과 같은 임시 심볼(펼친 책 윤곽 + 줄 두 개)을 그린다.
//   원본을 받으면 drawSymbol()을 원본 SVG 래스터로 바꾼다. 배포 빌드는 원본이 없으면 실패한다(scripts/packaging-env.mjs)

export type Rgb = readonly [number, number, number];

/** 06 §2.1 blue-600 (CI 블루) */
export const CI_BLUE: Rgb = [0, 119, 200];
/** 06 §2.1 red-600. Windows 작업표시줄 오버레이 뱃지 (macOS 독은 OS 기본 빨강을 쓴다) */
export const BADGE_RED: Rgb = [217, 58, 63];
export const WHITE: Rgb = [255, 255, 255];

/** RGBA, 왼쪽 위부터 한 줄씩 */
export interface Raster {
  width: number;
  height: number;
  data: Uint8Array;
}

export function createRaster(width: number, height = width): Raster {
  return { width, height, data: new Uint8Array(width * height * 4) };
}

type Shape = (x: number, y: number) => boolean;
const SS = 4; // 픽셀마다 4×4 표본으로 가장자리를 부드럽게

/** shape 안을 color로 칠한다 (source-over). 좌표는 픽셀 단위 실수 */
export function paint(r: Raster, color: Rgb, shape: Shape, opacity = 1): void {
  for (let py = 0; py < r.height; py++) {
    for (let px = 0; px < r.width; px++) {
      let hit = 0;
      for (let sy = 0; sy < SS; sy++)
        for (let sx = 0; sx < SS; sx++)
          if (shape(px + (sx + 0.5) / SS, py + (sy + 0.5) / SS)) hit++;
      if (hit === 0) continue;
      const a = (hit / (SS * SS)) * opacity;
      const i = (py * r.width + px) * 4;
      const da = (r.data[i + 3] ?? 0) / 255;
      const oa = a + da * (1 - a);
      for (let c = 0; c < 3; c++) {
        const dc = r.data[i + c] ?? 0;
        r.data[i + c] = Math.round((color[c]! * a + dc * da * (1 - a)) / oa);
      }
      r.data[i + 3] = Math.round(oa * 255);
    }
  }
}

/** shape 안을 투명하게 지운다 (트레이 점 둘레 틈) */
export function clear(r: Raster, shape: Shape): void {
  for (let py = 0; py < r.height; py++)
    for (let px = 0; px < r.width; px++)
      if (shape(px + 0.5, py + 0.5))
        r.data.fill(0, (py * r.width + px) * 4, (py * r.width + px) * 4 + 4);
}

export const circle =
  (cx: number, cy: number, radius: number): Shape =>
  (x, y) =>
    (x - cx) ** 2 + (y - cy) ** 2 <= radius ** 2;

export const roundedRect =
  (x0: number, y0: number, w: number, h: number, radius: number): Shape =>
  (x, y) => {
    if (x < x0 || y < y0 || x > x0 + w || y > y0 + h) return false;
    const dx = Math.max(x0 + radius - x, 0, x - (x0 + w - radius));
    const dy = Math.max(y0 + radius - y, 0, y - (y0 + h - radius));
    return dx * dx + dy * dy <= radius * radius;
  };

/** 접힌 선 그늘 (CI 블루를 어둡게) */
const FOLD_SHADE: Rgb = [0, 84, 148];

/**
 * 회사 심볼 자리 (임시). 가운데 (cx, cy), 폭 size. 원본 SVG를 받으면 이 함수만 바꾼다
 */
export function drawSymbol(r: Raster, color: Rgb, cx: number, cy: number, size: number): void {
  const w = size * 0.72;
  const h = size;
  const x0 = cx - w / 2;
  const y0 = cy - h / 2;
  const stroke = size * 0.11;
  const rad = size * 0.2;
  const outer = roundedRect(x0, y0, w, h, rad);
  const inner = roundedRect(
    x0 + stroke,
    y0 + stroke,
    w - 2 * stroke,
    h - 2 * stroke,
    Math.max(rad - stroke, 0),
  );
  paint(r, color, (x, y) => outer(x, y) && !inner(x, y));
  // 본문 줄 두 개
  const lx = x0 + w * 0.27;
  const lw = w * 0.46;
  for (const ly of [y0 + h * 0.3, y0 + h * 0.52])
    paint(r, color, roundedRect(lx, ly - stroke / 2, lw, stroke, stroke / 2));
}

/**
 * 앱 아이콘 (06 §6): macOS 그리드 둥근 사각형 + CI 블루 + 흰 심볼 + 오른쪽 아래 흰 삼각 "책 귀퉁이" 접힘
 * (세아위브 아이콘과 구분)
 */
export function drawAppIcon(size: number): Raster {
  const r = createRaster(size);
  // macOS Big Sur 그리드: 1024 중 824 본체, 모서리 반지름 약 185
  const body = size * (824 / 1024);
  const off = (size - body) / 2;
  const X = off + body;
  const Y = off + body;
  const fold = body * 0.28;
  const cut = (x: number, y: number) => x + y > X + Y - fold;
  const base = roundedRect(off, off, body, body, body * 0.2246);
  paint(r, CI_BLUE, (x, y) => base(x, y) && !cut(x, y));
  // 접힌 귀퉁이: (X-f, Y) · (X, Y-f) · (X-f, Y-f) 흰 삼각형, 접힌 선 쪽에 옅은 그늘
  const flap = (x: number, y: number) => x >= X - fold && y >= Y - fold && x + y <= X + Y - fold;
  paint(r, WHITE, flap);
  paint(r, FOLD_SHADE, (x, y) => flap(x, y) && x + y > X + Y - fold * 1.12, 0.35);
  drawSymbol(r, WHITE, size / 2 - body * 0.03, size / 2 - body * 0.03, body * 0.5);
  return r;
}

// ── 작업 표시줄 오버레이 뱃지 (DESK-02) (Windows) ───────────────────────

/** 3×5 글꼴. 1 = 칠함 */
const GLYPHS: Record<string, readonly string[]> = {
  '0': ['111', '101', '101', '101', '111'],
  '1': ['010', '110', '010', '010', '111'],
  '2': ['111', '001', '111', '100', '111'],
  '3': ['111', '001', '111', '001', '111'],
  '4': ['101', '101', '111', '001', '001'],
  '5': ['111', '100', '111', '001', '111'],
  '6': ['111', '100', '111', '101', '111'],
  '7': ['111', '001', '010', '010', '010'],
  '8': ['111', '101', '111', '101', '111'],
  '9': ['111', '101', '111', '001', '111'],
  '+': ['000', '010', '111', '010', '000'],
};

/** 빨간 원 + 흰 숫자. size 16 기준으로 그리고 크면 비례해서 키운다 */
export function drawOverlayBadge(text: string, size = 16): Raster {
  const r = createRaster(size);
  const s = size / 16;
  paint(r, BADGE_RED, circle(size / 2, size / 2, size / 2));
  const chars = [...text].filter((c) => GLYPHS[c]);
  if (chars.length === 0) return r;
  // 글자 3칸 + 사이 1칸. 세 글자("99+")는 11칸이라 16칸 원 안에 들어간다
  const cell = s;
  const width = (chars.length * 4 - 1) * cell;
  // 픽셀 경계에 맞춰 글자가 번지지 않게 한다
  const x0 = Math.round((size - width) / 2);
  const y0 = Math.round((size - 5 * cell) / 2);
  chars.forEach((ch, i) => {
    const g = GLYPHS[ch]!;
    g.forEach((row, gy) =>
      [...row].forEach((bit, gx) => {
        if (bit !== '1') return;
        const x = x0 + (i * 4 + gx) * cell;
        const y = y0 + gy * cell;
        paint(r, WHITE, (px, py) => px >= x && px < x + cell && py >= y && py < y + cell);
      }),
    );
  });
  return r;
}

// ── PNG (뱃지는 nativeImage.createFromBuffer로, 앱 아이콘은 빌드 스크립트가 파일로) ──

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Uint8Array): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}

/** RGBA 8비트 PNG. deflate는 node:zlib deflateSync를 넘긴다 */
export function encodePng(r: Raster, deflate: (b: Buffer) => Buffer): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(r.width, 0);
  ihdr.writeUInt32BE(r.height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const rows = Buffer.alloc((r.width * 4 + 1) * r.height);
  for (let y = 0; y < r.height; y++) {
    rows[y * (r.width * 4 + 1)] = 0; // filter none
    rows.set(r.data.subarray(y * r.width * 4, (y + 1) * r.width * 4), y * (r.width * 4 + 1) + 1);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflate(rows)),
    chunk('IEND', new Uint8Array()),
  ]);
}
