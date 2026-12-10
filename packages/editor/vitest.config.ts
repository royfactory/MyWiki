import { defineConfig } from 'vitest/config';

// 코어 테스트는 node 환경(서버에서 DOM 없이 동작해야 한다). React 테스트 파일은 맨 위에 @vitest-environment jsdom
export default defineConfig({
  test: { environment: 'node' },
});
