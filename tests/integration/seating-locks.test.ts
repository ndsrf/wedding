/**
 * Integration tests - approving a seat while the seating page saves the same guest.
 * Whatever the page does, neither side may be killed by a deadlock.
 */

import { randomUUID } from 'crypto';
import { NextRequest } from 'next/server';

jest.mock('@/lib/guests/api-handlers', () => ({ invalidateStatsForWedding: jest.fn() }));

import type { PendingApprovalResult } from '@/lib/ai/agent/types';
import { confirmProposal } from '@/lib/ai/proposals';
import { callHandler } from '@/lib/ai/tool-handlers';
import { prisma } from '@/lib/db/prisma';
import {
  randomAssignHandler,
  updateSeatingAssignmentsHandler,
  upsertTablesHandler,
} from '@/lib/seating/api-handlers';

let plannerId: string;
let weddingId: string;

beforeEach(async () => {
  ({ id: plannerId } = await prisma.weddingPlanner.create({
    data: { name: 'Locks', email: `locks-${randomUUID()}@test.com`, auth_provider: 'GOOGLE', created_by: 'test' },
  }));
  ({ id: weddingId } = await prisma.wedding.create({
    data: {
      planner_id: plannerId,
      couple_names: 'Ana & Leo',
      wedding_date: new Date('2027-06-15'),
      wedding_time: '17:00',
      location: 'Test',
      rsvp_cutoff_date: new Date('2027-06-01'),
      created_by: plannerId,
    },
  }));
});

afterEach(() => prisma.weddingPlanner.delete({ where: { id: plannerId } }));
afterAll(() => prisma.$disconnect());

const body = (data: object) => new NextRequest('http://localhost/x', { method: 'POST', body: JSON.stringify(data) });
type Ids = { from: string; to: string; guest: string };

it.each<[string, (ids: Ids) => Promise<Response>]>([
  ['drags the guest to the same table', ({ to, guest }) =>
    updateSeatingAssignmentsHandler(weddingId, body({ assignments: [{ guest_id: guest, table_id: to }] }))],
  ['deletes their old table and saves the new one', ({ from, to }) =>
    upsertTablesHandler(weddingId, body({ delete_ids: [from], tables: [{ id: to, number: 5, capacity: 8 }] }))],
  ['seats everyone at random', () => randomAssignHandler(weddingId)],
])('survives when the page %s', async (_name, save) => {
  // No free seat at the old table, so random seating has to pick the new one.
  const [from, to] = await Promise.all(
    [[1, 0], [5, 8]].map(([number, capacity]) =>
      prisma.table.create({ data: { wedding_id: weddingId, number, capacity } })),
  );
  const { members: [guest] } = await prisma.family.create({
    data: {
      wedding_id: weddingId,
      name: 'Locke',
      magic_token: randomUUID(),
      members: { create: [{ name: 'Anna', type: 'ADULT', attending: true, table_id: from.id }] },
    },
    include: { members: true },
  });
  const decider = { id: 'admin-1', role: 'wedding_admin' as const, weddingId, channel: 'web' as const };
  const ctx = { role: decider.role, weddingId, plannerId, actor: { id: decider.id, channel: decider.channel } };
  const { proposalId } = (await callHandler('assign_family_to_table', ctx, {
    familyName: 'Locke', tableNumber: 5,
  })) as PendingApprovalResult;

  // While the new table is held, the approval queues for it first and the page second.
  const { confirming, saving } = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT 1 FROM "tables" WHERE "id" = ${to.id} FOR UPDATE`;
    const [{ pid }] = await tx.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`;
    // Outside the transaction, which would keep seeing its first list of connections.
    const queued = async (count: number) => {
      for (let waiting = 0; waiting < count; ) {
        [{ waiting }] = await prisma.$queryRaw<Array<{ waiting: number }>>`
          WITH RECURSIVE queue(pid) AS (
            SELECT ${pid}::int
            UNION SELECT a.pid FROM pg_stat_activity a JOIN queue q ON q.pid = ANY(pg_blocking_pids(a.pid))
          ) SELECT count(*)::int - 1 AS waiting FROM queue`;
      }
    };
    const confirming = confirmProposal(decider, proposalId);
    await queued(1);
    const saving = save({ from: from.id, to: to.id, guest: guest.id });
    await queued(2);
    return { confirming, saving };
  }, { timeout: 10_000 });

  expect(await confirming).toMatchObject({ status: 'executed' });
  expect((await saving).status).toBe(200);
});
