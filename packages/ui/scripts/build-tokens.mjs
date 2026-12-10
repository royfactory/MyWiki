// 06 §7 토큰 JSON(tokens/*.json) → src/styles/tokens.css (CSS 변수).
// 값은 06 §2.2~§2.5 표와 같아야 한다. 바꾸면 `pnpm contrast`로 대비를 다시 확인한다.
// 사용: node scripts/build-tokens.mjs        (생성)
//       node scripts/build-tokens.mjs --check (생성 결과가 파일과 다르면 exit 1)
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = new URL('../', import.meta.url);
const read = (name) => JSON.parse(readFileSync(new URL(`tokens/${name}`, root), 'utf8'));

export function loadTokens() {
  const primitives = read('primitives.json');
  const light = read('semantic.light.json');
  const dark = read('semantic.dark.json');
  const typography = read('typography.json');
  return { primitives, light, dark, typography };
}

/** primitives를 평평하게: { 'blue.600': '#0077C8', white: '#FFFFFF' } */
export function flattenPrimitives(primitives) {
  const out = {};
  for (const [k, v] of Object.entries(primitives)) {
    if (k.startsWith('$')) continue;
    if (typeof v === 'string') out[k] = v;
    else for (const [step, value] of Object.entries(v)) out[`${k}.${step}`] = value;
  }
  return out;
}

/** "{blue.600}" → "#0077C8" (참조가 아니면 그대로) */
export function resolveValue(value, prims) {
  const m = /^\{([\w.-]+)\}$/.exec(value);
  if (!m) return value;
  const v = prims[m[1]];
  if (!v) throw new Error(`알 수 없는 primitive 참조: ${value}`);
  return v;
}

/** 라이트·다크 시맨틱 값을 실제 값으로 (다크는 라이트를 바탕으로 덮어쓴다) */
export function resolvedThemes() {
  const { primitives, light, dark } = loadTokens();
  const prims = flattenPrimitives(primitives);
  const strip = (o) => Object.fromEntries(Object.entries(o).filter(([k]) => !k.startsWith('$')));
  const l = Object.fromEntries(
    Object.entries(strip(light)).map(([k, v]) => [k, resolveValue(v, prims)]),
  );
  const d = {
    ...l,
    ...Object.fromEntries(Object.entries(strip(dark)).map(([k, v]) => [k, resolveValue(v, prims)])),
  };
  return { light: l, dark: d, prims };
}

const varName = (key) => `--${key.replace(/\./g, '-')}`;
const kebab = (s) => s.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

function cssValue(value) {
  const m = /^\{([\w.-]+)\}$/.exec(value);
  return m ? `var(--p-${m[1].replace(/\./g, '-')})` : value;
}

export function buildCss() {
  const { primitives, light, dark, typography } = loadTokens();
  const prims = flattenPrimitives(primitives);
  const lines = [];
  lines.push(
    '/*',
    ' * 세아리브로 디자인 토큰 — 06-design-system.md §2·§3·§4 (v0.1)',
    ' * 생성 파일: packages/ui/tokens/*.json → node packages/ui/scripts/build-tokens.mjs',
    ' * 직접 고치지 말고 JSON을 고친 뒤 다시 생성한다. 대비 검사: pnpm contrast',
    ' */',
    ':root {',
    '  color-scheme: light;',
    '  /* primitive (06 §2.1) — 컴포넌트에서 직접 쓰지 않는다 */',
  );
  for (const [k, v] of Object.entries(prims)) lines.push(`  --p-${k.replace(/\./g, '-')}: ${v};`);
  lines.push('', '  /* semantic — light (06 §2.2, §2.4, §2.5) */');
  for (const [k, v] of Object.entries(light)) {
    if (k.startsWith('$')) continue;
    lines.push(`  ${varName(k)}: ${cssValue(v)};`);
  }
  lines.push('', '  /* typography · layout (06 §3, §4) */');
  for (const [k, v] of Object.entries(typography)) {
    if (k.startsWith('$')) continue;
    if (typeof v === 'string') {
      lines.push(`  ${varName(k)}: ${v};`);
      continue;
    }
    for (const [prop, val] of Object.entries(v))
      lines.push(`  ${varName(k)}-${kebab(prop)}: ${val};`);
    const family = k.startsWith('doc.code')
      ? 'var(--font-mono)'
      : k.startsWith('doc.')
        ? 'var(--font-body)'
        : 'var(--font-sans)';
    lines.push(`  ${varName(k)}: ${v.weight} ${v.size}/${v.lineHeight} ${family};`);
  }
  lines.push('}', '', "[data-theme='dark'] {", '  color-scheme: dark;');
  for (const [k, v] of Object.entries(dark)) {
    if (k.startsWith('$')) continue;
    lines.push(`  ${varName(k)}: ${cssValue(v)};`);
  }
  lines.push(
    '}',
    '',
    '/* UX-07 페이지별 본문 글꼴 (06 §3.1) */',
    "[data-font='serif'] {",
    '  --font-body: var(--font-serif);',
    '}',
    "[data-font='mono'] {",
    '  --font-body: var(--font-mono);',
    '}',
    '',
    '/* 06 §4.2 prefers-reduced-motion이면 모션 0 */',
    '@media (prefers-reduced-motion: reduce) {',
    '  :root {',
    '    --motion-fast: 0ms;',
    '    --motion-panel: 0ms;',
    '    --motion-fade: 0ms;',
    '  }',
    '}',
    '',
  );
  return lines.join('\n');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const target = new URL('src/styles/tokens.css', root);
  const css = buildCss();
  if (process.argv.includes('--check')) {
    const current = readFileSync(target, 'utf8');
    if (current !== css) {
      console.error(
        'tokens.css가 tokens/*.json과 다릅니다. node scripts/build-tokens.mjs 로 다시 생성하세요',
      );
      process.exit(1);
    }
    console.log('tokens.css 최신');
  } else {
    writeFileSync(target, css);
    console.log('tokens.css 생성');
  }
}
