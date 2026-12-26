/**
 * Executors for the approval tools: how each proposal is checked and committed.
 *
 * Payloads hold resolved ids and the values the human saw in the preview. The
 * check compares those, names included, with the database under row locks, so a
 * proposal is never applied on top of data that changed since. Every write is
 * scoped to the proposal's tenant again, whatever the payload says.
 *
 * Lock order is table, then family members, as in the seating page's handlers.
 */

import { z } from 'zod';
import { invalidateStatsForWedding } from '@/lib/guests/api-handlers';
import { isSeatedRsvpChange } from '@/lib/guests/seated-rsvp';
import { toTrackingEvent } from '@/lib/guests/audit';
import { recordInvoicePayment } from '@/lib/invoices/service';
import type { Prisma } from '@prisma/client';
import type { ExecutionScope, ProposalExecutor } from './types';

/** The couple are not family members but take two seats at their table. */
export const COUPLE_SEATS = 2;

export const PAYMENT_METHODS = ['CASH', 'BANK_TRANSFER', 'PAYPAL', 'BIZUM', 'REVOLUT', 'OTHER'] as const;

function requireWedding(scope: ExecutionScope): string {
  if (!scope.weddingId) throw new Error('Proposal has no wedding');
  return scope.weddingId;
}

function requirePlanner(scope: ExecutionScope): string {
  if (!scope.plannerId) throw new Error('Proposal has no planner');
  return scope.plannerId;
}

interface LockedMember {
  id: string;
  name: string;
  attending: boolean | null;
  table_id: string | null;
}

async function lockMembers(tx: Prisma.TransactionClient, weddingId: string, familyId: string, ids: string[]) {
  const rows = await tx.$queryRaw<LockedMember[]>`
    SELECT m."id", m."name", m."attending", m."table_id"
    FROM "family_members" m
    JOIN "families" f ON f."id" = m."family_id"
    WHERE m."id" = ANY(${ids}::text[]) AND f."id" = ${familyId} AND f."wedding_id" = ${weddingId}
    ORDER BY m."id"
    FOR UPDATE OF m`;
  return new Map(rows.map((r) => [r.id, r]));
}

// ── update_family_rsvp ────────────────────────────────────────────────────────

const rsvpPayloadSchema = z.object({
  familyId: z.string().min(1),
  members: z
    .array(
      z.object({
        id: z.string().min(1),
        name: z.string(),
        expectedAttending: z.boolean().nullable(),
        attending: z.boolean(),
      }),
    )
    .min(1),
});
export type RsvpPayload = z.infer<typeof rsvpPayloadSchema>;

const updateFamilyRsvp: ProposalExecutor<RsvpPayload> = {
  version: 1,
  roles: ['wedding_admin', 'planner'],
  scope: 'wedding',
  payloadSchema: rsvpPayloadSchema,

  async check(tx, payload, scope) {
    const current = await lockMembers(tx, requireWedding(scope), payload.familyId, payload.members.map((m) => m.id));
    const unchanged = payload.members.every((m) => {
      const row = current.get(m.id);
      return row !== undefined && row.name === m.name && row.attending === m.expectedAttending;
    });
    if (!unchanged) return { ok: false, reason: 'rsvp_changed' };
    // Seated after the proposal was made.
    const seated = payload.members.some((m) => isSeatedRsvpChange(current.get(m.id)!, m.attending));
    return seated ? { ok: false, reason: 'rsvp_seated' } : { ok: true };
  },

  async execute(tx, payload, scope) {
    const weddingId = requireWedding(scope);
    for (const attending of [true, false]) {
      const ids = payload.members.filter((m) => m.attending === attending).map((m) => m.id);
      if (ids.length === 0) continue;
      const { count } = await tx.familyMember.updateMany({
        where: { id: { in: ids }, family: { id: payload.familyId, wedding_id: weddingId } },
        data: { attending },
      });
      if (count !== ids.length) throw new Error('Unexpected number of members updated');
    }

    const family = await tx.family.findFirstOrThrow({
      where: { id: payload.familyId, wedding_id: weddingId },
      select: { name: true, _count: { select: { members: true } } },
    });
    // Same audit entry as an edit from the guest list.
    await tx.trackingEvent.create({
      data: toTrackingEvent({
        action: 'update',
        family_id: payload.familyId,
        wedding_id: weddingId,
        admin_id: scope.deciderId,
        details: {
          family_name: family.name,
          updated_fields: ['members'],
          members_count: family._count.members,
          proposal_id: scope.proposalId,
        },
      }),
    });

    return {
      message: `Updated ${payload.members.length} member(s) for family "${family.name}".`,
      family: family.name,
      updated: payload.members.map((m) => ({ member: m.name, attending: m.attending })),
    };
  },

  afterCommit: (_payload, scope) => invalidateStatsForWedding(requireWedding(scope)),
};

// ── assign_family_to_table ────────────────────────────────────────────────────

const seatingPayloadSchema = z.object({
  familyId: z.string().min(1),
  tableId: z.string().min(1),
  tableNumber: z.number().int(),
  members: z
    .array(z.object({ id: z.string().min(1), name: z.string(), expectedTableId: z.string().nullable() }))
    .min(1),
});
export type SeatingPayload = z.infer<typeof seatingPayloadSchema>;

const assignFamilyToTable: ProposalExecutor<SeatingPayload> = {
  version: 1,
  roles: ['wedding_admin', 'planner'],
  scope: 'wedding',
  payloadSchema: seatingPayloadSchema,

  async check(tx, payload, scope) {
    const weddingId = requireWedding(scope);
    // Seating anyone at this table needs a key-share lock on its row, so while
    // it is held the occupancy counted below cannot grow.
    const [table] = await tx.$queryRaw<Array<{ number: number; capacity: number }>>`
      SELECT "number", "capacity" FROM "tables"
      WHERE "id" = ${payload.tableId} AND "wedding_id" = ${weddingId}
      FOR UPDATE`;
    const current = await lockMembers(tx, weddingId, payload.familyId, payload.members.map((m) => m.id));
    const unchanged = payload.members.every((m) => {
      const row = current.get(m.id);
      return (
        row !== undefined && row.name === m.name && row.attending === true && row.table_id === m.expectedTableId
      );
    });
    if (!unchanged) return { ok: false, reason: 'seating_changed' };
    if (!table || table.number !== payload.tableNumber) {
      return { ok: false, reason: 'table_changed' };
    }

    const occupancy =
      (await tx.familyMember.count({
        where: { table_id: payload.tableId, id: { notIn: payload.members.map((m) => m.id) } },
      })) +
      (await tx.wedding.count({ where: { id: weddingId, couple_table_id: payload.tableId } })) * COUPLE_SEATS;
    return occupancy + payload.members.length <= table.capacity
      ? { ok: true }
      : { ok: false, reason: 'table_full' };
  },

  async execute(tx, payload, scope) {
    const weddingId = requireWedding(scope);
    // Same as the admin seating handler: append to the table's order, and drop
    // the custom position, which belonged to the previous table.
    const { _max } = await tx.familyMember.aggregate({
      where: { table_id: payload.tableId },
      _max: { seat_index: true },
    });
    let nextIndex = (_max.seat_index ?? -1) + 1;
    for (const member of payload.members) {
      const { count } = await tx.familyMember.updateMany({
        where: { id: member.id, family: { id: payload.familyId, wedding_id: weddingId } },
        data: { table_id: payload.tableId, seat_index: nextIndex++, seat_angle: null },
      });
      if (count !== 1) throw new Error('Unexpected number of members updated');
    }

    const names = payload.members.map((m) => m.name);
    return {
      message: `Seated ${names.length} member(s) at table ${payload.tableNumber}.`,
      table: payload.tableNumber,
      assignedMembers: names,
    };
  },

  afterCommit: (_payload, scope) => invalidateStatsForWedding(requireWedding(scope)),
};

// ── record_invoice_payment ────────────────────────────────────────────────────

const decimalString = z.string().regex(/^-?\d+\.\d{2}$/);

const paymentPayloadSchema = z.object({
  invoiceId: z.string().min(1),
  amount: z.number().positive(),
  paymentDate: z.iso.datetime(),
  method: z.enum(PAYMENT_METHODS),
  reference: z.string().nullable(),
  expected: z.object({
    status: z.string(),
    currency: z.string(),
    total: decimalString,
    amountPaid: decimalString,
  }),
});
export type PaymentPayload = z.infer<typeof paymentPayloadSchema>;

const recordPayment: ProposalExecutor<PaymentPayload> = {
  version: 1,
  roles: ['planner'],
  scope: 'planner',
  payloadSchema: paymentPayloadSchema,

  async check(tx, payload, scope) {
    const plannerId = requirePlanner(scope);
    await tx.$queryRaw`
      SELECT 1 FROM "invoices" WHERE "id" = ${payload.invoiceId} AND "planner_id" = ${plannerId} FOR UPDATE`;
    const invoice = await tx.invoice.findFirst({
      where: { id: payload.invoiceId, planner_id: plannerId },
      select: { status: true, currency: true, total: true, amount_paid: true },
    });
    const { expected } = payload;
    const unchanged =
      invoice !== null &&
      invoice.status === expected.status &&
      invoice.currency === expected.currency &&
      invoice.total.toFixed(2) === expected.total &&
      invoice.amount_paid.toFixed(2) === expected.amountPaid;
    return unchanged ? { ok: true } : { ok: false, reason: 'invoice_changed' };
  },

  async execute(tx, payload, scope) {
    const { updatedInvoice, totalPaid, invoiceTotal, newStatus } = await recordInvoicePayment(
      requirePlanner(scope),
      payload.invoiceId,
      {
        amount: payload.amount,
        paymentDate: new Date(payload.paymentDate),
        method: payload.method,
        reference: payload.reference,
      },
      tx,
    );
    return {
      message: `Payment of ${payload.amount} ${updatedInvoice.currency} recorded on invoice ${updatedInvoice.invoice_number}.`,
      invoiceNumber: updatedInvoice.invoice_number,
      amountRecorded: payload.amount,
      totalPaid: Math.round(totalPaid * 100) / 100,
      outstanding: Math.round((invoiceTotal - totalPaid) * 100) / 100,
      newInvoiceStatus: newStatus,
    };
  },
};

// ── Registry ──────────────────────────────────────────────────────────────────

export const PROPOSAL_EXECUTORS: Record<string, ProposalExecutor> = {
  update_family_rsvp: updateFamilyRsvp,
  assign_family_to_table: assignFamilyToTable,
  record_invoice_payment: recordPayment,
};
