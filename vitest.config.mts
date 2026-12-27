import { defineConfig } from 'vitest/config';

// Unit specs beside the source. HTTP, deployment and compiled-output checks stay in test/*.test.mjs.
export default defineConfig({
  resolve: { alias: [{ find: /^#src\/(.*)\.js$/, replacement: new URL('./src/', import.meta.url).pathname + '$1.ts' }] },
  test: { globals: true, include: ['src/**/*.spec.ts'], env: { NODE_ENV: 'test' } },
});
