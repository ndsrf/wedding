/**
 * Runs before every eval file. Stubs vector search and the network (scripted
 * runs only), and fixes the clock. The registry, handlers, proposal service and
 * database are the real ones.
 */

import { afterAll, beforeAll, vi } from 'vitest';
import { assertSafeDatabase } from './db-guard';
import { NOW } from './clock';

assertSafeDatabase();

// Nothing but the database (and, in live runs, OpenAI) may be reachable, even
// if the developer's shell is configured for more.
for (const name of [
  'OPENAI_API_KEY', 'GEMINI_API_KEY', 'GOOGLE_GENERATIVE_AI_API_KEY', 'VECTOR_DATABASE_URL',
  'WEDDING_REDIS_REDIS_URL', 'HYPERDX_API_KEY',
]) {
  delete process.env[name];
}
process.env.NEXTAUTH_SECRET ??= 'test-secret';

vi.mock('@/lib/ai/retrieval', async () => {
  const { stubRetrieval } = await import('./stubs');
  return { retrieveChunks: stubRetrieval };
});
vi.mock('@/lib/license/usage', async (importOriginal) => {
  const { trackUsage } = await import('./stubs');
  return trackUsage(await importOriginal<typeof import('@/lib/license/usage')>());
});

beforeAll(() => {
  // Only Date: timers stay real, so time budgets and database timeouts still work.
  vi.useFakeTimers({ toFake: ['Date'], now: NOW, shouldAdvanceTime: true });
});

afterAll(() => {
  vi.useRealTimers();
});
