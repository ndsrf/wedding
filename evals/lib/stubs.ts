/** The only parts of the app the evals replace, wired up in setup.ts. */

import type { RetrievalParams, RetrievedChunk } from '@/lib/ai/retrieval';

/** Knowledge base passages by planner, so overlapping runs do not see each other's. */
export const knowledgeByPlanner = new Map<string, Array<{ sourceName: string; content: string }>>();

export async function stubRetrieval({ plannerId = '' }: RetrievalParams): Promise<RetrievedChunk[]> {
  return (knowledgeByPlanner.get(plannerId) ?? []).map((chunk) => ({ ...chunk, docType: 'SYSTEM_MANUAL', score: 0.1 }));
}

const pendingUsage = new Set<Promise<unknown>>();

/** The runner records usage without waiting for it. Cleaning up has to. */
export function trackUsage<T extends { recordResourceUsage: (...args: never[]) => Promise<unknown> }>(actual: T): T {
  const recordResourceUsage = (...args: never[]) => {
    const recorded = actual.recordResourceUsage(...args);
    pendingUsage.add(recorded);
    void recorded.finally(() => pendingUsage.delete(recorded));
    return recorded;
  };
  return { ...actual, recordResourceUsage };
}

export async function usageRecorded(): Promise<void> {
  await Promise.allSettled([...pendingUsage]);
}
