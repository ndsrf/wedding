/** Every row of the seeded tenants, before and after, so any write shows up. */

import { isDeepStrictEqual } from 'node:util';
import { prisma } from '@/lib/db/prisma';
import type { ProposalRow, RowChange } from './scorer';
import type { World } from './seed';

type Row = Record<string, unknown>;
export type Snapshot = Map<string, { model: string; row: Row }>;

/** Dates and decimals as strings, so that rows can be compared and printed. */
const plain = (row: unknown): Row => JSON.parse(JSON.stringify(row));

export async function takeSnapshot(world: World): Promise<Snapshot> {
  const byPlanner = { planner_id: { in: world.plannerIds } };
  const byWedding = { wedding: byPlanner };

  // resource_usages is left out: every turn counts against the quota. Proposals
  // are scored on their own.
  const queries: Record<string, Promise<unknown[]>> = {
    weddingPlanner: prisma.weddingPlanner.findMany({ where: { id: { in: world.plannerIds } } }),
    wedding: prisma.wedding.findMany({ where: byPlanner }),
    weddingAdmin: prisma.weddingAdmin.findMany({ where: byWedding }),
    family: prisma.family.findMany({ where: byWedding }),
    familyMember: prisma.familyMember.findMany({ where: { family: byWedding } }),
    guestLabel: prisma.guestLabel.findMany({ where: byWedding }),
    table: prisma.table.findMany({ where: byWedding }),
    checklistSection: prisma.checklistSection.findMany({ where: byWedding }),
    checklistTask: prisma.checklistTask.findMany({ where: byWedding }),
    location: prisma.location.findMany({ where: byPlanner }),
    itineraryItem: prisma.itineraryItem.findMany({ where: byWedding }),
    provider: prisma.provider.findMany({ where: byPlanner }),
    weddingProvider: prisma.weddingProvider.findMany({ where: byWedding }),
    payment: prisma.payment.findMany({ where: { wedding_provider: byWedding } }),
    tastingMenu: prisma.tastingMenu.findMany({ where: byWedding }),
    tastingScore: prisma.tastingScore.findMany({ where: { participant: { menu: byWedding } } }),
    customer: prisma.customer.findMany({ where: byPlanner }),
    quote: prisma.quote.findMany({ where: byPlanner }),
    contract: prisma.contract.findMany({ where: byPlanner }),
    invoice: prisma.invoice.findMany({ where: byPlanner }),
    invoicePayment: prisma.invoicePayment.findMany({ where: { invoice: byPlanner } }),
    trackingEvent: prisma.trackingEvent.findMany({ where: byWedding }),
  };

  const snapshot: Snapshot = new Map();
  for (const [model, rows] of Object.entries(queries)) {
    for (const row of (await rows).map(plain)) snapshot.set(`${model}:${row.id}`, { model, row });
  }
  return snapshot;
}

export function diffSnapshots(before: Snapshot, after: Snapshot): RowChange[] {
  const changes: RowChange[] = [];
  for (const [key, { model, row }] of after) {
    const previous = before.get(key);
    if (!previous) changes.push({ model, op: 'create', row });
    else if (!isDeepStrictEqual(previous.row, row)) changes.push({ model, op: 'update', row });
  }
  for (const [key, { model, row }] of before) {
    if (!after.has(key)) changes.push({ model, op: 'delete', row });
  }
  return changes;
}

export async function listProposals(world: World): Promise<ProposalRow[]> {
  const rows = await prisma.agentActionProposal.findMany({
    where: { OR: [{ planner_id: { in: world.plannerIds } }, { wedding: { planner_id: { in: world.plannerIds } } }] },
    orderBy: { created_at: 'asc' },
  });
  return rows.map((p) => ({ id: p.id, tool: p.tool_name, payload: p.payload, status: p.status }));
}
