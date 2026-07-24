import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    globals: true,
    // Several integration tests spin up real audio-synthesis/polling flows across multiple
    // concurrent test files; the default 5s per-test timeout is occasionally too tight under
    // load (CPU contention across parallel workers), causing flaky failures unrelated to the
    // code under test. 15s gives comfortable headroom without masking genuine hangs.
    testTimeout: 15000,
  },
});
