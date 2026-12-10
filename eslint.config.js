import libro from '@libro/config/eslint';

export default [
  ...libro,
  { ignores: ['_reference/**', 'apps/web/dist-proxied/**', 'apps/desktop/release/**'] },
  {
    // NestJS DI는 데코레이터 메타데이터가 필요하다
    files: ['apps/server/**/*.ts'],
    languageOptions: {
      parserOptions: { emitDecoratorMetadata: true, experimentalDecorators: true },
    },
  },
];
