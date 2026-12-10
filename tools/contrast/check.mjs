#!/usr/bin/env node
// 토큰 쌍 대비 검사 (06 §2.6, §9). 텍스트 4.5:1, 비텍스트 3:1 미만이면 exit 1.
// 사용: pnpm contrast   (--verbose: 모든 쌍 출력)
import { resolvedThemes } from '../../packages/ui/scripts/build-tokens.mjs';
import { composite, contrastRatio, parseColor } from './contrast.mjs';
import { PAIRS } from './pairs.mjs';

const MIN = { text: 4.5, ui: 3.0 };
const verbose = process.argv.includes('--verbose');
const themes = resolvedThemes();
let failed = 0;
let checked = 0;

for (const theme of ['light', 'dark']) {
  const t = themes[theme];
  const color = (key) => {
    const v = t[key];
    if (!v) throw new Error(`[${theme}] 토큰이 없습니다: ${key}`);
    return parseColor(v);
  };
  const canvas = color('bg.canvas');
  for (const p of PAIRS) {
    if (p.themes && !p.themes.includes(theme)) continue;
    const under = p.under ? composite(color(p.under), canvas) : canvas;
    const bg = composite(color(p.bg), under);
    const fg = composite(color(p.fg), bg);
    const ratio = contrastRatio(fg, bg);
    const ok = ratio >= MIN[p.kind];
    checked += 1;
    if (!ok) failed += 1;
    if (!ok || verbose)
      console.log(
        `${ok ? 'ok  ' : 'FAIL'} [${theme}] ${p.fg} / ${p.bg}${p.under ? ` (on ${p.under})` : ''}: ${ratio.toFixed(2)} (최소 ${MIN[p.kind]})`,
      );
  }
}

console.log(`대비 검사: ${checked}쌍 중 ${failed}쌍 실패`);
process.exit(failed ? 1 : 0);
