/**
 * Integration tests - attacks on the NupciBot guarantees, against PostgreSQL
 *
 * Stale sessions and API keys, data renamed under a pending proposal, tenant
 * scoping of the knowledge base, and what the Prisma clients print.
 */

import { randomUUID } from 'crypto';
import { NextRequest } from 'next/server';
import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';
import { PrismaClient } from '@prisma/client';

jest.mock('@/lib/auth/middleware', () => ({ getCurrentUser: jest.fn() }));
jest.mock('@/lib/guests/api-handlers', () => ({ invalidateStatsForWedding: jest.fn() }));
jest.mock('@/lib/ai/embeddings', () => ({ generateEmbeddings: jest.fn(async () => [[1, 2, 3]]) }));
jest.mock('@/lib/db/vector-prisma', () => ({ isVectorEnabled: () => true, vectorPrisma: { $queryRawUnsafe: jest.fn() } }));

import { GET as getProposalRoute } from '@/app/(public)/api/nupcibot/proposals/[id]/route';
import { POST as confirmRoute } from '@/app/(public)/api/nupcibot/proposals/[id]/confirm/route';
import { GET as openMcp, POST as postMcp } from '@/app/(public)/mcp/route';
import { confirmProposal, type ProposalDecider } from '@/lib/ai/proposals';
import type { PendingApprovalResult } from '@/lib/ai/agent/types';
import { retrieveChunks } from '@/lib/ai/retrieval';
import { callHandler, type ToolContext } from '@/lib/ai/tool-handlers';
import { generateApiKey, hashApiKey, validateApiKey } from '@/lib/auth/api-key';
import { getCurrentUser } from '@/lib/auth/middleware';
import { prisma } from '@/lib/db/prisma';
import { vectorPrisma } from '@/lib/db/vector-prisma';

const mockUser = getCurrentUser as jest.Mock;

let plannerId: string;
let weddingId: string;

beforeEach(async () => {
  const tag = randomUUID();
  ({ id: plannerId } = await prisma.weddingPlanner.create({
    data: { name: 'Security Planner', email: `security-${tag}@test.com`, auth_provider: 'GOOGLE', created_by: 'test' },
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

afterEach(async () => {
  jest.restoreAllMocks();
  await prisma.weddingApiKey.deleteMany({ where: { OR: [{ planner_id: plannerId }, { wedding_id: weddingId }] } });
  await prisma.weddingPlanner.deleteMany({ where: { id: plannerId } });
});

afterAll(() => prisma.$disconnect());

const createAdmin = () =>
  prisma.weddingAdmin.create({
    data: { email: `a-${randomUUID()}@test.com`, name: 'Ana', auth_provider: 'GOOGLE', wedding_id: weddingId, invited_by: plannerId },
  });

const createFamily = (names = ['Guest One', 'Guest Two'], attending: boolean | null = null) =>
  prisma.family.create({
    data: {
      wedding_id: weddingId,
      name: `Family ${randomUUID()}`,
      magic_token: randomUUID(),
      members: { create: names.map((name) => ({ name, type: 'ADULT' as const, attending })) },
    },
    include: { members: { orderBy: { name: 'asc' } } },
  });

async function propose(ctx: ToolContext, tool: string, args: Record<string, unknown>) {
  const result = (await callHandler(tool, ctx, args)) as PendingApprovalResult;
  expect(result.status).toBe('pending_approval');
  return result.proposalId;
}

const attendance = async (familyId: string) =>
  (await prisma.familyMember.findMany({ where: { family_id: familyId }, orderBy: { name: 'asc' } })).map((m) => m.attending);

describe('a session that outlived its account', () => {
  const params = (id: string) => ({ params: Promise.resolve({ id }) });
  const confirm = (id: string) =>
    confirmRoute(
      new NextRequest(`http://localhost/api/nupcibot/proposals/${id}/confirm`, {
        method: 'POST',
        body: '{}',
        headers: { 'Content-Type': 'application/json' },
      }),
      params(id),
    );

  /** Sessions last 30 days and keep their role when it can no longer be revalidated. */
  async function expectRevoked(user: object, role: ToolContext['role'], actorId: string, revoke: () => Promise<unknown>) {
    const family = await createFamily();
    const ctx: ToolContext = { role, weddingId, plannerId, actor: { id: actorId, channel: 'web' } };
    const args = { familyName: family.name, attending: true };
    const [before, after] = [await propose(ctx, 'update_family_rsvp', args), await propose(ctx, 'update_family_rsvp', args)];
    mockUser.mockResolvedValue(user);

    expect((await getProposalRoute(new NextRequest('http://localhost/x'), params(before))).status).toBe(200);
    await revoke();
    expect((await confirm(after)).status).toBe(403);
    expect((await getProposalRoute(new NextRequest('http://localhost/x'), params(before))).status).toBe(403);
    expect(await attendance(family.id)).toEqual([null, null]);
  }

  it('cannot decide once the wedding admin was removed', async () => {
    const { id } = await createAdmin();
    await expectRevoked({ id, role: 'wedding_admin', wedding_id: weddingId, planner_id: plannerId }, 'wedding_admin', id, () =>
      prisma.weddingAdmin.delete({ where: { id } }),
    );
  });

  it('cannot decide once the planner was disabled', async () => {
    await expectRevoked({ id: plannerId, role: 'planner', planner_id: plannerId }, 'planner', plannerId, () =>
      prisma.weddingPlanner.update({ where: { id: plannerId }, data: { enabled: false } }),
    );
  });

  it('cannot decide once the planner sub-account was disabled', async () => {
    const { id } = await prisma.plannerSubAccount.create({
      data: { company_planner_id: plannerId, email: `sub-${randomUUID()}@test.com`, name: 'Sub', created_by: plannerId },
    });
    await expectRevoked({ id, role: 'planner', planner_id: plannerId }, 'planner', id, () =>
      prisma.plannerSubAccount.update({ where: { id }, data: { enabled: false } }),
    );
  });
});

describe('API keys', () => {
  async function createKey(role: 'planner' | 'wedding_admin') {
    const key = generateApiKey();
    const { id } = await prisma.weddingApiKey.create({
      data: {
        name: 'k',
        key_hash: hashApiKey(key),
        role,
        planner_id: plannerId,
        wedding_id: role === 'wedding_admin' ? weddingId : null,
        expires_at: new Date(Date.now() + 60_000),
      },
    });
    return { id, key };
  }

  it('stop working when the planner is disabled', async () => {
    const { key } = await createKey('planner');
    expect(await validateApiKey(key)).toMatchObject({ role: 'planner', planner_id: plannerId });
    await prisma.weddingPlanner.update({ where: { id: plannerId }, data: { enabled: false } });
    expect(await validateApiKey(key)).toBeNull();
  });

  it('stop working in an open MCP session once deleted', async () => {
    const { id, key } = await createKey('wedding_admin');
    const stream = await openMcp(
      new NextRequest('http://localhost/mcp', { headers: { Authorization: `Bearer ${key}`, Accept: 'text/event-stream' } }),
    );
    const reader = stream.body!.getReader();
    const read = async () => new TextDecoder().decode((await reader.read()).value);
    const sessionId = /sessionId=([0-9a-f-]+)/.exec(await read())![1];
    const call = () =>
      postMcp(
        new NextRequest(`http://localhost/mcp?sessionId=${sessionId}`, {
          method: 'POST',
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_guest_list' } }),
        }),
      );

    expect((await call()).status).toBe(202);
    expect(await read()).toContain('"result"');

    await prisma.weddingApiKey.delete({ where: { id } });
    expect((await call()).status).toBe(401);
    await reader.cancel();
  });
});

describe('what the human approved', () => {
  it('goes stale when a member of the preview was renamed meanwhile', async () => {
    const admin: ProposalDecider = { id: 'admin-1', role: 'wedding_admin', weddingId, channel: 'web' };
    const ctx: ToolContext = { role: 'wedding_admin', weddingId, plannerId, actor: { id: 'admin-1', channel: 'web' } };
    const table = await prisma.table.create({ data: { wedding_id: weddingId, number: 1, capacity: 8 } });
    const [pending, seated] = [await createFamily(), await createFamily(undefined, true)];
    const ids = [
      await propose(ctx, 'update_family_rsvp', { familyName: pending.name, memberUpdates: [{ memberName: 'Guest One', attending: true }] }),
      await propose(ctx, 'assign_family_to_table', { familyName: seated.name, tableNumber: 1, memberNames: ['Guest One'] }),
    ];
    // The preview says "Guest One", but these ids are now someone else.
    for (const { members } of [pending, seated]) {
      await prisma.familyMember.update({ where: { id: members[0].id }, data: { name: 'Guest Three' } });
    }

    for (const id of ids) expect(await confirmProposal(admin, id)).toMatchObject({ status: 'stale' });
    expect(await attendance(pending.id)).toEqual([null, null]);
    expect(await prisma.familyMember.count({ where: { table_id: table.id } })).toBe(0);
  });
});

describe('confirming while the seating page saves', () => {
  it('waits for it instead of deadlocking', async () => {
    const ctx: ToolContext = { role: 'wedding_admin', weddingId, plannerId, actor: { id: 'admin-1', channel: 'web' } };
    const table = await prisma.table.create({ data: { wedding_id: weddingId, number: 1, capacity: 8 } });
    const [family, other] = [await createFamily(undefined, true), await createFamily(undefined, true)];
    const id = await propose(ctx, 'assign_family_to_table', { familyName: family.name, tableNumber: 1 });

    // The page saves guest by guest: one at this table first, then one of the family.
    const { confirming } = await prisma.$transaction(async (tx) => {
      await tx.familyMember.update({ where: { id: other.members[0].id }, data: { table_id: table.id } });
      const confirming = confirmProposal({ id: 'admin-1', role: 'wedding_admin', weddingId, channel: 'web' }, id);
      for (let waiting = 0; waiting === 0; ) {
        [{ waiting }] = await prisma.$queryRaw<Array<{ waiting: number }>>`
          SELECT count(*)::int AS waiting FROM pg_stat_activity
          WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE '%"tables"%FOR UPDATE%'`;
      }
      await tx.familyMember.update({ where: { id: family.members[0].id }, data: { seat_angle: 90 } });
      return { confirming };
    });

    expect(await confirming).toMatchObject({ status: 'executed' });
    expect(await prisma.familyMember.count({ where: { table_id: table.id } })).toBe(3);
  });
});

describe('knowledge base', () => {
  // pgvector may not be installed, so a private schema stands in for it.
  const schema = `kb_${randomUUID().replace(/-/g, '')}`;
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, options: `-c search_path=${schema}`, max: 1 });
  const kb = new PrismaClient({ adapter: new PrismaPg(pool as never) });

  beforeAll(async () => {
    await pool.query(`
      CREATE SCHEMA ${schema};
      CREATE DOMAIN vector AS text;
      CREATE FUNCTION distance(text, text) RETURNS float8 LANGUAGE sql IMMUTABLE AS 'SELECT 0::float8';
      CREATE OPERATOR ${schema}.<=> (LEFTARG = text, RIGHTARG = text, FUNCTION = ${schema}.distance);
      CREATE TYPE "DocType" AS ENUM ('WEDDING_DOCUMENT', 'WAYS_OF_WORKING', 'SYSTEM_MANUAL', 'REFERENCES');
      CREATE TABLE document_chunks (
        content text, embedding vector, "sourceName" text, "fullUrl" text, metadata jsonb, "docType" "DocType",
        "weddingId" text, "plannerId" text, "weddingProviderId" text, "paymentId" text, "locationId" text);
      INSERT INTO document_chunks (content, "sourceName", "docType", "weddingId", "plannerId", metadata) VALUES
        ('own wedding', 's', 'WEDDING_DOCUMENT', 'w1', 'p1', NULL),
        ('sibling wedding', 's', 'WEDDING_DOCUMENT', 'w2', 'p1', NULL),
        ('other planner', 's', 'WEDDING_DOCUMENT', 'w3', 'p2', NULL),
        ('admin manual', 's', 'SYSTEM_MANUAL', NULL, NULL, '{"role":"admin"}'),
        ('planner manual', 's', 'SYSTEM_MANUAL', NULL, NULL, '{"role":"planner"}');`);
  });

  beforeEach(() => {
    (vectorPrisma!.$queryRawUnsafe as jest.Mock).mockImplementation((sql: string, ...args: unknown[]) =>
      kb.$queryRawUnsafe(sql, ...args),
    );
  });

  afterAll(async () => {
    await pool.query(`DROP SCHEMA ${schema} CASCADE`);
    await kb.$disconnect();
  });

  const search = async (scope: { role: 'planner' | 'wedding_admin'; weddingId?: string; plannerId?: string }) =>
    (await retrieveChunks({ query: 'q', topK: 20, ...scope })).map((c) => c.content).sort();

  it('returns only what each role may read', async () => {
    expect(await search({ role: 'wedding_admin', weddingId: 'w1', plannerId: 'p1' })).toEqual(['admin manual', 'own wedding']);
    expect(await search({ role: 'planner', plannerId: 'p1' })).toEqual(['own wedding', 'planner manual', 'sibling wedding']);
    expect(await search({ role: 'planner', plannerId: 'p1', weddingId: 'w1' })).toEqual([
      'admin manual', 'own wedding', 'planner manual', 'sibling wedding',
    ]);
  });
});

describe('logs', () => {
  it('never hold the arguments of a failed query', async () => {
    const printed: unknown[] = [];
    for (const method of ['log', 'info', 'warn', 'error'] as const) {
      jest.spyOn(console, method).mockImplementation((...args) => void printed.push(...args));
    }
    // What a client older than its schema, or a wrong type, produces.
    const where = { name: { contains: 'Marisol Ortega' }, unknown_field: 1 } as never;
    await expect(prisma.family.findMany({ where })).rejects.toThrow('unknown_field');
    // PostgreSQL quotes the value it could not read.
    await expect(prisma.$queryRaw`SELECT ${'Marisol'}::int`).rejects.toThrow('Marisol');

    expect(printed.join('\n')).toContain('unknown_field');
    expect(printed.join('\n')).toContain('22P02');
    expect(printed.join('\n')).not.toContain('Marisol');
  });
});
