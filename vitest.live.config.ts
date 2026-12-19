import { defineConfig } from 'vitest/config';

/** Tests that read the real Zcash testnet: npm run test:live */
export default defineConfig({
  test: { include: ['tests/live/**/*.test.ts'], testTimeout: 60_000 },
});
