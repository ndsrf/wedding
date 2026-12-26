/**
 * Integration tests - NupciBot proposal API against PostgreSQL
 *
 * Proposes through the real tool handler and decides through the real routes
 * and service. Only the session is faked.
 */

import { randomUUID } from 'crypto';
import { NextRequest } from 'next/server';
import { prisma } from '@/lib/db/prisma';
import { callHandler } from '@/lib/ai/tool-handlers';
import { getCurrentUser } from '@/lib/auth/middleware';
import { GET as list } from '@/app/(public)/api/nupcibot/proposals/route';
import { POST as confirm } from '@/app/(public)/api/nupcibot/proposals/[id]/confirm/route';
import type { PendingApprovalResult } from '@/lib/ai/agent/types';

jest.mock('@/lib/auth/middleware', () => ({ getCurrentUser: jest.fn() }));
jest.mock('@/lib/guests/api-handlers', () => ({ invalidateStatsForWedding: jest.fn() }));
const mockUser = getCurrentUser as jest.Mock;

let plannerId: string;
let weddingId: string;
const adminId = `admin-${randomUUID()}`;
const otherAdminId = `other-${randomUUID()}`;
const conversationId = randomUUID();

const couple = () => ({ id: adminId, role: 'wedding_admin', wedding_id: weddingId, planner_id: plannerId });

beforeAll(async () => {
  ({ id: plannerId } = await prisma.weddingPlanner.create({
    data: { name: 'API Planner', email: `proposal-api-${randomUUID()}@test.com`, auth_provider: 'GOOGLE', created_by: 'test' },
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
  // The API looks the session's account up again.
  await prisma.weddingAdmin.createMany({
    data: [adminId, otherAdminId].map((id) => ({
      id,
      email: `${id}@test.com`,
      name: 'Ana',
      auth_provider: 'GOOGLE' as const,
      wedding_id: weddingId,
      invited_by: plannerId,
    })),
  });
});

afterAll(async () => {
  // Cascades to the wedding, families and proposals.
  await prisma.weddingPlanner.delete({ where: { id: plannerId } });
  await prisma.$disconnect();
});

it('lists and confirms a proposal for its author only, exactly once', async () => {
  const family = await prisma.family.create({
    data: {
      wedding_id: weddingId,
      name: 'Api Family',
      magic_token: randomUUID(),
      members: { create: [{ name: 'Api Guest', type: 'ADULT' }] },
    },
  });
  const proposed = (await callHandler(
    'update_family_rsvp',
    { role: 'wedding_admin', weddingId, plannerId, actor: { id: adminId, channel: 'web', conversationId } },
    { familyName: 'Api Family', attending: true },
  )) as PendingApprovalResult;

  const attending = async () =>
    (await prisma.familyMember.findFirstOrThrow({ where: { family_id: family.id } })).attending;
  const listCards = async () => {
    const res = await list(
      new NextRequest(`http://localhost/api/nupcibot/proposals?conversationId=${conversationId}&language=IT`),
    );
    return (await res.json()).data.proposals;
  };
  const post = () =>
    confirm(
      new NextRequest(`http://localhost/api/nupcibot/proposals/${proposed.proposalId}/confirm`, {
        method: 'POST',
        body: '{}',
        headers: { 'Content-Type': 'application/json' },
      }),
      { params: Promise.resolve({ id: proposed.proposalId }) },
    );

  // Another member of the same wedding did not ask for it.
  mockUser.mockResolvedValue({ ...couple(), id: otherAdminId });
  expect(await listCards()).toEqual([]);
  expect((await post()).status).toBe(404);
  expect(await attending()).toBeNull();

  mockUser.mockResolvedValue(couple());
  expect(await listCards()).toEqual([
    expect.objectContaining({ id: proposed.proposalId, lines: ['Api Guest: in attesa → presente'] }),
  ]);

  const responses = await Promise.all([post(), post()]);
  expect(responses.map((r) => r.status)).toEqual([200, 200]);
  expect(await attending()).toBe(true);
  expect(await prisma.trackingEvent.count({ where: { family_id: family.id } })).toBe(1);
  expect(await listCards()).toEqual([]);
});
