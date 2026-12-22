import { fileURLToPath } from 'node:url';
import { defineConfig, mergeConfig } from 'vitest/config';
import baseConfig from '../../../vitest.config.ts';

export default mergeConfig(
  baseConfig,
  defineConfig({
    cacheDir: fileURLToPath(new URL('../../../node_modules/.cache/harness-vitest', import.meta.url)),
    test: {
      root: fileURLToPath(new URL('.', import.meta.url)),
      include: ['good.test.ts'],
      coverage: {
        include: ['good.ts'],
        exclude: [],
        reportsDirectory: fileURLToPath(new URL('../../../coverage/harness-selftest', import.meta.url)),
      },
    },
  }),
);
