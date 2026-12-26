import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

// NupciBot evals. They need a migrated PostgreSQL database in DATABASE_URL.
export default defineConfig({
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  test: {
    setupFiles: ['evals/lib/setup.ts'],
    projects: [
      {
        extends: true,
        test: { name: 'scripted', include: ['evals/scripted.eval.ts', 'evals/live-harness.eval.ts'], testTimeout: 30_000 },
      },
      { extends: true, test: { name: 'live', include: ['evals/live.eval.ts'] } },
    ],
  },
});
