import { prisma } from '@/lib/db/prisma';
import type { ProposalDecider } from '@/lib/ai/proposals/types';
import type { AuthenticatedUser } from '@/types/api';

/**
 * The web decider for a signed-in user, or null for roles that decide nothing.
 * `id` is the same session id the chat routes store as the proposal's actor. A
 * couple with several weddings has one WeddingAdmin row per wedding, and the
 * session carries the id and wedding_id of the same row.
 *
 * Sessions last 30 days and survive the removal of their account, so the
 * account is looked up again before anything is shown or decided.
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

async function isAccountActive({ id, role, wedding_id, planner_id }: AuthenticatedUser): Promise<boolean> {
  // Prisma reads undefined as "no filter".
  if (role === 'wedding_admin' && id && wedding_id) {
    return (await prisma.weddingAdmin.count({ where: { id, wedding_id } })) > 0;
  }
  if (role === 'planner' && id && planner_id) {
    const owner = { id: planner_id, enabled: true };
    return id === planner_id
      ? (await prisma.weddingPlanner.count({ where: owner })) > 0
      : (await prisma.plannerSubAccount.count({ where: { id, enabled: true, planner: owner } })) > 0;
  }
  return false;
}
