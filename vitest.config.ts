import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: [
      'tests/unit/base/**/*.test.ts',
      'tests/unit/core/**/*.test.ts',
      'tests/unit/build/**/*.test.ts',
      'tests/unit/admin-web/**/*.test.ts',
    ],
    environment: 'node',
    globals: false,
  },
});
