// 개발 모드: tsc --watch로 빌드하고 역할 4개(api 4200, gateway 4201, worker 4202, collab 4203)를 node --watch로 띄운다.
// 사용: pnpm --filter @libro/server dev   (루트에서는 pnpm dev)
import { spawn, spawnSync } from 'node:child_process';

const tsc = ['exec', 'tsc', '-p', 'tsconfig.build.json'];
// Windows는 pnpm이 pnpm.cmd라 셸을 거쳐야 실행된다
const shell = process.platform === 'win32';
const first = spawnSync('pnpm', tsc, { stdio: 'inherit', shell });
if (first.status !== 0) process.exit(first.status ?? 1);

const roles = (process.env.LIBRO_DEV_ROLES ?? 'api,gateway,collab,worker')
  .split(',')
  .filter(Boolean);
const children = [
  spawn('pnpm', [...tsc, '--watch', '--preserveWatchOutput'], { stdio: 'inherit', shell }),
  ...roles.map((role) =>
    spawn(
      process.execPath,
      ['--env-file-if-exists=../../.env', '--watch-path=dist', 'dist/main.js', `--role=${role}`],
      { stdio: 'inherit' },
    ),
  ),
];
const shutdown = () => children.forEach((c) => c.kill('SIGTERM'));
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
