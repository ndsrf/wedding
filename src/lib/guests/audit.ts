/**
 * Guest Management - Audit Logging
 *
 * Functions for logging guest CRUD operations for audit trail
 */

import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db/prisma';

export type AuditAction = 'create' | 'update' | 'delete';

interface AuditLogEntry {
  action: AuditAction;
  family_id: string;
  wedding_id: string;
  admin_id: string;
  details: Record<string, unknown>;
}

/** Map an audit entry to the tracking event that stores it */
export function toTrackingEvent(entry: AuditLogEntry) {
  return {
    family_id: entry.family_id,
    wedding_id: entry.wedding_id,
    event_type: 'RSVP_UPDATED' as const, // Using existing enum, could be extended
    admin_triggered: true,
    metadata: {
      audit_action: entry.action,
      admin_id: entry.admin_id,
      details: entry.details as Prisma.InputJsonValue,
      timestamp: new Date().toISOString(),
    },
  };
}

/**
 * Log audit event for guest management operations
 */
export async function logAuditEvent(entry: AuditLogEntry): Promise<void> {
  try {
    // Create a tracking event for audit purposes
    await prisma.trackingEvent.create({ data: toTrackingEvent(entry) });
  } catch (error) {
    // Log error but don't throw - audit logging should not break the main operation
    console.error('Failed to log audit event:', error);
  }
}

/**
 * Log several audit events in a single insert
 */
export async function logAuditEvents(entries: AuditLogEntry[]): Promise<void> {
  try {
    await prisma.trackingEvent.createMany({ data: entries.map(toTrackingEvent) });
  } catch (error) {
    console.error('Failed to log audit events:', error);
  }
}
