#!/usr/bin/env node
// 사용자 화면(5280)용 빌드: .env의 LIBRO_PROXIED_BASE_PATH(기본 /code/ports/5280/)를 base로
// 의존 패키지(shared·ui·editor)를 빌드한 뒤 apps/web을 dist-proxied/로 빌드한다 (UX-08, 04 §11.2).
// 실행: pnpm proxied:build  (빌드 + 서버: pnpm proxied)
// dist-proxied/는 사용자가 보는 화면이다. 빌드가 실패하면 이전 결과를 그대로 두도록 임시 폴더에 빌드한 뒤 바꾼다.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const env = { ...process.env };
try {
  for (const line of readFileSync(`${root}.env`, 'utf8').split('\n')) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
    if (m && env[m[1]] === undefined) env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
} catch {
  // .env가 없으면 기본값
}
const base = env.LIBRO_PROXIED_BASE_PATH || '/code/ports/5280/';

const run = (args, extraEnv = {}) => {
  const r = spawnSync('pnpm', args, {
    cwd: root,
    stdio: 'inherit',
    env: { ...env, ...extraEnv },
    shell: process.platform === 'win32', // Windows: pnpm.cmd
  });
  if (r.status !== 0) process.exit(r.status ?? 1);
};

// 1) 의존 패키지 (exports가 dist를 가리킨다)
run([
  '--filter',
  '@libro/shared',
  '--filter',
  '@libro/ui',
  '--filter',
  '@libro/editor',
  'run',
  'build',
]);

// 2) 웹: 임시 폴더에 빌드 → 성공하면 dist-proxied와 바꾼다
const web = `${root}apps/web/`;
const tmp = `${web}dist-proxied.next`;
rmSync(tmp, { recursive: true, force: true });
run(
  [
    '--filter',
    '@libro/web',
    'exec',
    'vite',
    'build',
    '--outDir',
    'dist-proxied.next',
    '--emptyOutDir',
  ],
  {
    LIBRO_BASE_PATH: base,
    // .env의 NODE_ENV=development(개발 서버용)를 이어받으면 React 개발 모드 번들이 된다 → 사용자 화면은 항상 production
    NODE_ENV: 'production',
  },
);
// 바꾸기 전에 글자 파일을 미리 압축해 둔다(.br·.gz) — 서빙은 serve-proxied.mjs가 Accept-Encoding으로 고른다
const { precompress } = await import(pathToFileURL(`${web}scripts/precompress.mjs`).href);
const pc = precompress(tmp);
console.log(
  `precompress: ${pc.count}개 ${(pc.raw / 1024).toFixed(0)}KB → br ${(pc.br / 1024).toFixed(0)}KB`,
);
const out = `${web}dist-proxied`;
const old = `${web}dist-proxied.prev`;
rmSync(old, { recursive: true, force: true });
if (existsSync(out)) renameSync(out, old);
renameSync(tmp, out);
rmSync(old, { recursive: true, force: true });
console.log(`proxied build: apps/web/dist-proxied (base ${base})`);
