import { isAccountActive } from '@/lib/auth/active-account';
import type { ProposalDecider } from '@/lib/ai/proposals/types';
import type { AuthenticatedUser } from '@/types/api';

/**
 * The web decider for a signed-in user, or null for roles that decide nothing.
 * `id` is the same session id the chat routes store as the proposal's actor. A
 * couple with several weddings has one WeddingAdmin row per wedding, and the
 * session carries the id and wedding_id of the same row.
 *
 * The account is checked here too: a session is let through when its own check
 * could not reach the database, and an approval must not be.
 */
export async function webDecider(user: AuthenticatedUser): Promise<ProposalDecider | null> {
  if (!(await isAccountActive(user))) return null;
  if (user.role === 'planner') {
    return { id: user.id, role: 'planner', plannerId: user.planner_id, channel: 'web' };
  }
  if (user.role === 'wedding_admin') {
    return { id: user.id, role: 'wedding_admin', weddingId: user.wedding_id, channel: 'web' };
  }
  return null;
}
