import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

// No database here. The evals that need one run with vitest.evals.config.ts.
export default defineConfig({
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  // tsconfig says "preserve" for Next; component tests need the JSX compiled.
  oxc: { jsx: { runtime: 'automatic' } },
  test: { include: ['tests/vitest/**/*.test.ts', 'evals/tests/**/*.test.ts'] },
});
