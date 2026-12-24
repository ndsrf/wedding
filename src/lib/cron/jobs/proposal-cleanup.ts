import { cleanUpProposals } from '@/lib/ai/proposals';
import { deleteOldMessages } from '@/lib/ai/proposals/whatsapp-inbox';
import type { CronJob } from '../types';

/**
 * Marks overdue NupciBot proposals as EXPIRED, erases the content of those
 * older than 90 days (the audit row stays), and deletes the day-old records
 * that protect against duplicate WhatsApp messages. Safe to run on every tick.
 */
export const proposalCleanupJob: CronJob = {
  name: 'proposal-cleanup',
  async run() {
    return { ...(await cleanUpProposals()), messagesDeleted: await deleteOldMessages() };
  },
};
