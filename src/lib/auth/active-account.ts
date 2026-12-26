import { isMasterAdmin } from '@/lib/auth/oauth';
import { prisma } from '@/lib/db/prisma';
import type { AuthenticatedUser } from '@/types/api';

/**
 * Whether the account a session was issued for still exists and is enabled.
 * The session is a signed cookie valid for 30 days, so nothing else notices
 * that an account was removed or disabled.
 */
export async function isAccountActive(user: AuthenticatedUser): Promise<boolean> {
  const { id, email, role, wedding_id, planner_id } = user;
  if (role === 'master_admin') return Boolean(email) && isMasterAdmin(email);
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
