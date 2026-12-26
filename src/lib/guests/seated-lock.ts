import type { Prisma } from '@prisma/client';

export interface LockedFamilyMember {
  id: string;
  name: string;
  attending: boolean | null;
  table_id: string | null;
  table_number: number | null;
}

/**
 * Reads the members of these families and locks their rows until the transaction
 * ends, so nobody can be seated between the seated-RSVP check and the write.
 */
export function lockFamilyMembers(tx: Prisma.TransactionClient, familyIds: string[]) {
  return tx.$queryRaw<LockedFamilyMember[]>`
    SELECT m."id", m."name", m."attending", m."table_id", t."number" AS "table_number"
    FROM "family_members" m
    LEFT JOIN "tables" t ON t."id" = m."table_id"
    WHERE m."family_id" = ANY(${familyIds}::text[])
    ORDER BY m."id"
    FOR UPDATE OF m`;
}
