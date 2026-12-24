/**
 * Wedding admin phone numbers
 *
 * The WhatsApp webhook identifies a wedding admin by phone number alone, so a
 * number must belong to at most one admin across all active weddings. Every
 * path that sets WeddingAdmin.phone has to go through these helpers.
 */

import { prisma } from '@/lib/db/prisma';
import { processPhoneNumber } from '@/lib/phone-utils';

/** Whether another admin of an active wedding already uses this (processed) phone. */
export async function isAdminPhoneTaken(phone: string, excludeAdminId?: string): Promise<boolean> {
  const conflict = await prisma.weddingAdmin.findFirst({
    where: {
      phone,
      ...(excludeAdminId ? { id: { not: excludeAdminId } } : {}),
      wedding: { status: 'ACTIVE' },
    },
    select: { id: true },
  });
  return conflict !== null;
}

/**
 * Normalize a phone submitted for an existing admin and check it is free.
 * An unchanged number is kept as is, so other profile fields stay editable.
 */
export async function resolveAdminPhoneUpdate(
  adminId: string,
  phone: string | null,
): Promise<{ phone: string | null; conflict: boolean }> {
  const admin = await prisma.weddingAdmin.findUnique({
    where: { id: adminId },
    select: { phone: true, wedding: { select: { wedding_country: true } } },
  });
  if (phone === (admin?.phone ?? null)) return { phone, conflict: false };

  const processed = processPhoneNumber(phone, admin?.wedding.wedding_country);
  if (!processed || processed === admin?.phone) return { phone: processed, conflict: false };
  return { phone: processed, conflict: await isAdminPhoneTaken(processed, adminId) };
}
