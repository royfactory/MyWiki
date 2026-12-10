import { defineConfig } from 'vitest/config';

// 단위: pnpm test (src/**/*.test.ts) / 통합(Docker): pnpm test:integration (*.integration.test.ts)
const integration = process.env.LIBRO_TEST_KIND === 'integration';
export default defineConfig({
  test: {
    include: integration ? ['src/**/*.integration.test.ts'] : ['src/**/*.test.ts'],
    exclude: integration ? [] : ['src/**/*.integration.test.ts', 'node_modules/**'],
    hookTimeout: 180_000,
    testTimeout: 60_000,
    fileParallelism: false,
  },
});
