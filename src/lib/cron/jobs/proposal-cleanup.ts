import { cleanUpProposals } from '@/lib/ai/proposals';
import type { CronJob } from '../types';

/**
 * Marks overdue NupciBot proposals as EXPIRED and erases the content of those
 * older than 90 days (the audit row stays). Safe to run on every tick.
 */
export const proposalCleanupJob: CronJob = {
  name: 'proposal-cleanup',
  async run() {
    return cleanUpProposals();
  },
};
