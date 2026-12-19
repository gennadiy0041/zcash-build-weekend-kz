import { defineConfig } from 'vitest/config';

/** A complete round in the installed Chrome or Edge: npm run test:browser */
export default defineConfig({
  test: { include: ['tests/browser/**/*.test.ts'], testTimeout: 180_000, hookTimeout: 60_000 },
});
