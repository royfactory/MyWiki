import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv } from 'vite';

/** "/code/ports/5280" → "/code/ports/5280/" (앞뒤 슬래시 보장) */
export function normalizeBase(raw: string | undefined): string {
  const v = (raw ?? '/').trim() || '/';
  return `/${v.replace(/^\/+|\/+$/g, '')}/`.replace(/^\/\/$/, '/');
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, '../../', 'LIBRO_');
  // UX-08 하위 경로: 빌드 시 LIBRO_BASE_PATH (pnpm proxied는 LIBRO_PROXIED_BASE_PATH로 넘긴다). src/lib/basePath.ts 참고
  const base = normalizeBase(process.env.LIBRO_BASE_PATH ?? env.LIBRO_BASE_PATH);
  const port = (name: string, def: number) => Number(env[name] ?? def);
  const api = `http://127.0.0.1:${port('LIBRO_API_PORT', 4200)}`;
  const gateway = `ws://127.0.0.1:${port('LIBRO_GATEWAY_PORT', 4201)}`;
  const collab = `ws://127.0.0.1:${port('LIBRO_COLLAB_PORT', 4203)}`;
  // 개발 서버도 같은 origin으로 API·WS를 넘긴다(Refresh 쿠키·Origin 검사). base가 붙어 오면 떼고 넘긴다
  const strip = (p: string) => (base === '/' ? p : '/' + p.slice(base.length));
  return {
    base,
    envDir: '../../',
    envPrefix: 'LIBRO_PUBLIC_',
    plugins: [react(), tailwindcss()],
    server: {
      port: port('LIBRO_WEB_PORT', 5273),
      strictPort: true,
      proxy: {
        [`${base}api`]: { target: api, rewrite: strip },
        [`${base}rt`]: { target: gateway, ws: true, rewrite: strip },
        [`${base}collab`]: { target: collab, ws: true, rewrite: strip },
      },
    },
    build: { sourcemap: true, chunkSizeWarningLimit: 1500 },
    test: {
      environment: 'jsdom',
      setupFiles: ['./src/test-setup.ts'],
    },
  };
});
