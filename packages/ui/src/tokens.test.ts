// @vitest-environment node
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
// @ts-expect-error -- 빌드 스크립트(.mjs)에는 타입 선언이 없다
import { buildCss, resolvedThemes } from '../scripts/build-tokens.mjs';

describe('06 §7 토큰', () => {
  it('tokens.css가 tokens/*.json에서 생성한 결과와 같다', () => {
    const file = readFileSync(new URL('./styles/tokens.css', import.meta.url), 'utf8');
    expect(file).toBe(buildCss());
  });
  it('06 §2.2·§2.3 주요 값', () => {
    const { light, dark } = resolvedThemes() as {
      light: Record<string, string>;
      dark: Record<string, string>;
    };
    expect(light['bg.sidebar']).toBe('#003459');
    expect(light['bg.sidebar-active']).toBe('#0077C8');
    expect(light['text.primary']).toBe('#181B31');
    expect(light['border.focus']).toBe('#007FFF');
    expect(dark['bg.canvas']).toBe('#0B1622');
    expect(dark['bg.sidebar']).toBe('#00243F');
    expect(dark['text.link']).toBe('#70B4E3');
    expect(dark['collab.1']).toBe('#70B4E3');
  });
});

describe('06 §7.3 Tailwind 테마', () => {
  it('글자색 @utility text-X가 테마 색 --color-X와 이름이 겹치지 않는다(겹치면 면 색이 글자에 칠해진다)', () => {
    const css = readFileSync(new URL('./styles/theme.css', import.meta.url), 'utf8');
    const colors = new Set([...css.matchAll(/--color-([\w-]+):/g)].map((m) => m[1]));
    const clashes = [...css.matchAll(/@utility text-([\w-]+)/g)]
      .map((m) => m[1]!)
      .filter((n) => colors.has(n));
    expect(clashes).toEqual([]);
  });
});
