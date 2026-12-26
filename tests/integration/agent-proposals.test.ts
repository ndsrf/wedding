/**
 * Integration tests - NupciBot proposals (propose, then commit)
 *
 * Runs the real tool handlers and proposal service against PostgreSQL: the
 * guarantees under test (single execution, rollback, capacity, attempt limits)
 * depend on its locks and transactions.
 */

import { randomUUID } from 'crypto';
import { prisma } from '@/lib/db/prisma';
import { callHandler, type ToolContext } from '@/lib/ai/tool-handlers';
import {
  cleanUpProposals,
  confirmProposal,
  createProposal,
  decideByCode,
  getProposal,
  issueCode,
  listPendingProposals,
  rejectProposal,
  type ProposalDecider,
} from '@/lib/ai/proposals';
import { PROPOSAL_EXECUTORS } from '@/lib/ai/proposals/executors';
import { invalidateStatsForWedding } from '@/lib/guests/api-handlers';
import { recordInvoicePayment } from '@/lib/invoices/service';
import type { AgentActor, PendingApprovalResult } from '@/lib/ai/agent/types';

jest.mock('@/lib/guests/api-handlers', () => ({ invalidateStatsForWedding: jest.fn() }));
const mockInvalidate = invalidateStatsForWedding as jest.Mock;

process.env.NEXTAUTH_SECRET ??= 'test-secret';

interface Tenant {
  plannerId: string;
  weddingId: string;
  admin: ProposalDecider;
  adminCtx: ToolContext;
  planner: ProposalDecider;
  plannerCtx: ToolContext;
}

let a: Tenant;
let b: Tenant;
let consoleError: jest.SpyInstance;

async function createTenant(): Promise<Tenant> {
  const tag = randomUUID();
  const { id: plannerId } = await prisma.weddingPlanner.create({
    data: { name: 'Proposal Planner', email: `proposals-${tag}@test.com`, auth_provider: 'GOOGLE', created_by: 'test' },
  });
  const { id: weddingId } = await prisma.wedding.create({
    data: {
      planner_id: plannerId,
      couple_names: 'Ana & Leo',
      wedding_date: new Date('2027-06-15'),
      wedding_time: '17:00',
      location: 'Test',
      rsvp_cutoff_date: new Date('2027-06-01'),
      created_by: plannerId,
    },
  });
  const adminId = `admin-${tag}`;
  const plannerUserId = `planner-user-${tag}`;
  return {
    plannerId,
    weddingId,
    admin: { id: adminId, role: 'wedding_admin', weddingId, plannerId, channel: 'web' },
    adminCtx: { role: 'wedding_admin', weddingId, plannerId, actor: { id: adminId, channel: 'web' } },
    planner: { id: plannerUserId, role: 'planner', plannerId, channel: 'web' },
    plannerCtx: { role: 'planner', weddingId, plannerId, actor: { id: plannerUserId, channel: 'web' } },
  };
}

function createFamily(name: string, attending: Array<boolean | null> = [null, null], tenant = a) {
  return prisma.family.create({
    data: {
      wedding_id: tenant.weddingId,
      name,
      magic_token: randomUUID(),
      members: { create: attending.map((value, i) => ({ name: `${name} ${i + 1}`, type: 'ADULT', attending: value })) },
    },
    include: { members: { orderBy: { name: 'asc' } } },
  });
}

let nextTableNumber = 1;
function createTable(capacity: number) {
  return prisma.table.create({ data: { wedding_id: a.weddingId, number: nextTableNumber++, capacity } });
}

function createInvoice(total = 1000) {
  return prisma.invoice.create({
    data: { planner_id: a.plannerId, invoice_number: `INV-${randomUUID()}`, subtotal: total, total, status: 'ISSUED' },
  });
}

async function propose(ctx: ToolContext, tool: string, args: Record<string, unknown>): Promise<string> {
  const result = (await callHandler(tool, ctx, args)) as PendingApprovalResult;
  expect(result.status).toBe('pending_approval');
  return result.proposalId;
}

async function proposeRsvp(ctx = a.adminCtx, tenant = a) {
  const family = await createFamily(`Family ${randomUUID()}`, undefined, tenant);
  const id = await propose(ctx, 'update_family_rsvp', { familyName: family.name, attending: true });
  return { id, family };
}

const proposeSeating = (family: { name: string }, table: { number: number }) =>
  propose(a.adminCtx, 'assign_family_to_table', { familyName: family.name, tableNumber: table.number });

const proposePayment = (invoiceId: string, amount = 300) =>
  propose(a.plannerCtx, 'record_invoice_payment', { invoiceId, amount, paymentDate: '2026-12-01' });

const attendance = async (familyId: string) =>
  (await prisma.familyMember.findMany({ where: { family_id: familyId }, orderBy: { name: 'asc' } })).map((m) => m.attending);

const row = (id: string) => prisma.agentActionProposal.findUniqueOrThrow({ where: { id } });

const expire = (id: string) =>
  prisma.agentActionProposal.update({ where: { id }, data: { expires_at: new Date(Date.now() - 1000) } });

const withActor = (ctx: ToolContext, actor: Partial<AgentActor>): ToolContext => ({
  ...ctx,
  actor: { ...ctx.actor!, ...actor },
});

beforeAll(async () => {
  [a, b] = await Promise.all([createTenant(), createTenant()]);
});

beforeEach(() => {
  mockInvalidate.mockReset();
  consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(async () => {
  jest.restoreAllMocks();
  // Code uniqueness and lockout look at everything the actor has pending.
  await prisma.agentActionProposal.deleteMany({
    where: { OR: [a, b].flatMap((t) => [{ wedding_id: t.weddingId }, { planner_id: t.plannerId }]) },
  });
});

afterAll(async () => {
  // Cascades to weddings, families, tables, invoices and proposals.
  await prisma.weddingPlanner.deleteMany({ where: { id: { in: [a.plannerId, b.plannerId] } } });
  await prisma.$disconnect();
});

describe('proposing', () => {
  it('writes nothing but the proposal, and gives the model no code', async () => {
    const family = await createFamily('Propose Only');
    const result = (await callHandler('update_family_rsvp', withActor(a.adminCtx, { conversationId: 'c1' }), {
      familyName: 'Propose Only',
      attending: true,
    })) as PendingApprovalResult;

    expect(await attendance(family.id)).toEqual([null, null]);
    expect(await prisma.trackingEvent.count({ where: { family_id: family.id } })).toBe(0);
    expect(Object.keys(result).sort()).toEqual(['expiresAt', 'message', 'preview', 'proposalId', 'status']);

    const code = await issueCode(result.proposalId);
    expect(JSON.stringify(await getProposal(a.admin, result.proposalId))).not.toContain('code');
    expect((await row(result.proposalId)).code_hash).not.toContain(code);

    expect((await listPendingProposals(a.admin, { conversationId: 'c1' })).map((p) => p.id)).toEqual([result.proposalId]);
    expect(await listPendingProposals(a.admin, { conversationId: 'c2' })).toEqual([]);
  });

  it('fails closed without an actor', async () => {
    await expect(
      createProposal(
        { ...a.adminCtx, actor: undefined },
        { toolName: 'update_family_rsvp', payload: {}, preview: { kind: '', subject: '', changes: [] } },
      ),
    ).rejects.toThrow('actor');
  });
});

describe('confirming', () => {
  it('writes the RSVP once, with the same audit event and cache invalidation as an admin edit', async () => {
    const { id, family } = await proposeRsvp();

    expect(await confirmProposal(a.admin, id)).toMatchObject({ status: 'executed', alreadyDecided: false });
    expect(await attendance(family.id)).toEqual([true, true]);
    expect(await row(id)).toMatchObject({ status: 'EXECUTED', decided_by: a.admin.id, decided_at: expect.any(Date) });

    // A repeat returns the stored result and does not undo later edits.
    await prisma.familyMember.update({ where: { id: family.members[0].id }, data: { attending: false } });
    expect(await confirmProposal(a.admin, id)).toMatchObject({
      status: 'executed',
      alreadyDecided: true,
      result: { family: family.name },
    });
    expect(await attendance(family.id)).toEqual([false, true]);

    const events = await prisma.trackingEvent.findMany({ where: { family_id: family.id } });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      event_type: 'RSVP_UPDATED',
      admin_triggered: true,
      metadata: { audit_action: 'update', admin_id: a.admin.id },
    });
    expect(mockInvalidate.mock.calls).toEqual([[a.weddingId]]);
  });

  it('executes once when confirmed twice in parallel', async () => {
    const { id, family } = await proposeRsvp();
    const results = await Promise.all([confirmProposal(a.admin, id), confirmProposal(a.admin, id)]);

    expect(results.map((r) => r.status)).toEqual(['executed', 'executed']);
    expect(results.filter((r) => r.status === 'executed' && r.alreadyDecided)).toHaveLength(1);
    expect(await prisma.trackingEvent.count({ where: { family_id: family.id } })).toBe(1);
  });

  it('records a payment once when confirmed twice in parallel', async () => {
    const invoice = await createInvoice();
    const id = await proposePayment(invoice.id);
    const results = await Promise.all([confirmProposal(a.planner, id), confirmProposal(a.planner, id)]);

    for (const result of results) {
      expect(result).toMatchObject({ status: 'executed', result: { totalPaid: 300, newInvoiceStatus: 'PARTIAL' } });
    }
    const after = await prisma.invoice.findUniqueOrThrow({ where: { id: invoice.id }, include: { payments: true } });
    expect(after.payments).toHaveLength(1);
    expect(Number(after.amount_paid)).toBe(300);
    expect(after.status).toBe('PARTIAL');
  });

  it('expires an overdue proposal without writing', async () => {
    const { id, family } = await proposeRsvp();
    await expire(id);

    expect(await listPendingProposals(a.admin)).toEqual([]);
    expect(await getProposal(a.admin, id)).toMatchObject({ status: 'EXPIRED' });
    expect(await confirmProposal(a.admin, id)).toEqual({ status: 'expired', proposalId: id });
    expect((await row(id)).status).toBe('EXPIRED');
    expect(await attendance(family.id)).toEqual([null, null]);
  });

  it('keeps the write when afterCommit fails', async () => {
    const { id, family } = await proposeRsvp();
    mockInvalidate.mockRejectedValue(new Error('redis is down'));

    expect(await confirmProposal(a.admin, id)).toMatchObject({ status: 'executed' });
    expect(await attendance(family.id)).toEqual([true, true]);
    expect(consoleError).toHaveBeenCalledWith(expect.not.stringContaining('redis'));
  });

  it('rolls back and marks FAILED when the executor throws after writing', async () => {
    const { id, family } = await proposeRsvp();
    const { execute } = PROPOSAL_EXECUTORS.update_family_rsvp;
    jest.spyOn(PROPOSAL_EXECUTORS.update_family_rsvp, 'execute').mockImplementation(async (...args) => {
      await execute(...args);
      throw new Error(`boom ${family.name}`);
    });

    expect(await confirmProposal(a.admin, id)).toEqual({ status: 'failed', proposalId: id });
    expect(await attendance(family.id)).toEqual([null, null]);
    expect(await prisma.trackingEvent.count({ where: { family_id: family.id } })).toBe(0);
    expect(await row(id)).toMatchObject({ status: 'FAILED', result: null });
    expect(mockInvalidate).not.toHaveBeenCalled();
    expect(consoleError).toHaveBeenCalledWith(expect.not.stringContaining(family.name));

    // Not retried.
    jest.restoreAllMocks();
    expect(await confirmProposal(a.admin, id)).toEqual({ status: 'failed', proposalId: id });
  });
});

describe('stale proposals', () => {
  it('writes nothing when an RSVP changed meanwhile', async () => {
    const { id, family } = await proposeRsvp();
    await prisma.familyMember.update({ where: { id: family.members[1].id }, data: { attending: false } });

    expect(await confirmProposal(a.admin, id)).toMatchObject({ status: 'stale', reason: expect.any(String) });
    expect((await row(id)).status).toBe('STALE');
    expect(await attendance(family.id)).toEqual([null, false]);
    expect(await confirmProposal(a.admin, id)).toMatchObject({ status: 'stale', reason: expect.any(String) });
  });

  it('records only the first of two payments proposed on the same balance', async () => {
    const invoice = await createInvoice();
    const ids = [await proposePayment(invoice.id), await proposePayment(invoice.id)];
    const results = await Promise.all(ids.map((id) => confirmProposal(a.planner, id)));

    expect(results.map((r) => r.status).sort()).toEqual(['executed', 'stale']);
    expect(await prisma.invoicePayment.count({ where: { invoice_id: invoice.id } })).toBe(1);
  });

  it('refuses a payment when the invoice was cancelled meanwhile', async () => {
    const invoice = await createInvoice();
    const id = await proposePayment(invoice.id);
    await prisma.invoice.update({ where: { id: invoice.id }, data: { status: 'CANCELLED' } });
    expect(await confirmProposal(a.planner, id)).toMatchObject({ status: 'stale' });
    expect(await prisma.invoicePayment.count({ where: { invoice_id: invoice.id } })).toBe(0);
  });

  it('refuses a payload made for another tenant, whatever ids it holds', async () => {
    const foreign = await createFamily('Foreign', undefined, b);
    const { proposalId } = await createProposal(a.adminCtx, {
      toolName: 'update_family_rsvp',
      payload: {
        familyId: foreign.id,
        members: foreign.members.map((m) => ({ id: m.id, name: m.name, expectedAttending: null, attending: true })),
      },
      preview: { kind: 'update_family_rsvp', subject: '', changes: [] },
    });
    expect(await confirmProposal(a.admin, proposalId)).toMatchObject({ status: 'stale' });
    expect(await attendance(foreign.id)).toEqual([null, null]);
  });
});

describe('seating', () => {
  it('moves the family, appends it to the table order and clears custom positions', async () => {
    const table = await createTable(4);
    const seated = await createFamily('Already Seated', [true]);
    await prisma.familyMember.update({ where: { id: seated.members[0].id }, data: { table_id: table.id, seat_index: 3 } });
    const family = await createFamily('Movers', [true, true]);
    await prisma.familyMember.updateMany({ where: { family_id: family.id }, data: { seat_index: 0, seat_angle: 90 } });

    expect(await confirmProposal(a.admin, await proposeSeating(family, table))).toMatchObject({ status: 'executed' });
    const members = await prisma.familyMember.findMany({ where: { family_id: family.id }, orderBy: { seat_index: 'asc' } });
    expect(members.map((m) => [m.table_id, m.seat_index, m.seat_angle])).toEqual([
      [table.id, 4, null],
      [table.id, 5, null],
    ]);
    expect(mockInvalidate).toHaveBeenCalledWith(a.weddingId);
  });

  it('never overfills a table when two families are confirmed in parallel', async () => {
    const table = await createTable(3);
    const ids = [
      await proposeSeating(await createFamily('Race One', [true, true]), table),
      await proposeSeating(await createFamily('Race Two', [true, true]), table),
    ];
    const results = await Promise.all(ids.map((id) => confirmProposal(a.admin, id)));

    expect(results.map((r) => r.status).sort()).toEqual(['executed', 'stale']);
    expect(await prisma.familyMember.count({ where: { table_id: table.id } })).toBe(2);
  });

  it('goes stale when a guest moved or the couple took the seats', async () => {
    const [table, other] = [await createTable(2), await createTable(8)];
    const family = await createFamily('Moved Meanwhile', [true]);
    const moved = await proposeSeating(family, table);
    await prisma.familyMember.updateMany({ where: { family_id: family.id }, data: { table_id: other.id } });
    expect(await confirmProposal(a.admin, moved)).toMatchObject({ status: 'stale' });

    const crowded = await proposeSeating(family, table);
    await prisma.wedding.update({ where: { id: a.weddingId }, data: { couple_table_id: table.id } });
    expect(await confirmProposal(a.admin, crowded)).toMatchObject({ status: 'stale' });
    expect(await prisma.familyMember.count({ where: { table_id: table.id } })).toBe(0);
  });
});

describe('who may decide', () => {
  async function expectNoAccess(decider: ProposalDecider, id: string) {
    expect(await getProposal(decider, id)).toBeNull();
    expect(await listPendingProposals(decider)).toEqual([]);
    expect(await confirmProposal(decider, id)).toEqual({ status: 'not_found' });
    expect(await rejectProposal(decider, id)).toEqual({ status: 'not_found' });
    expect((await row(id)).status).toBe('PENDING');
  }

  it('refuses anyone but the actor for a web proposal, exactly like an unknown id', async () => {
    const { id } = await proposeRsvp();
    await expectNoAccess({ ...a.admin, id: 'another-admin' }, id); // wrong actor
    await expectNoAccess({ ...a.admin, weddingId: b.weddingId }, id); // wrong tenant
    await expectNoAccess({ ...a.planner, id: a.admin.id }, id); // wrong role, same id
    await expectNoAccess({ ...a.admin, weddingId: undefined }, id); // no tenant
    await expectNoAccess({ ...a.admin, channel: 'mcp' }, id); // an API key is not a signed-in user
    expect(await confirmProposal(a.admin, randomUUID())).toEqual({ status: 'not_found' });
  });

  it('refuses a planner whose company does not own the wedding', async () => {
    const { id } = await proposeRsvp(a.plannerCtx);
    await expectNoAccess({ ...a.planner, plannerId: b.plannerId }, id);
    await expectNoAccess({ ...a.planner, plannerId: b.plannerId, weddingId: a.weddingId }, id);
    expect(await confirmProposal(a.planner, id)).toMatchObject({ status: 'executed' });
  });

  it('lets any signed-in user of the tenant decide an MCP proposal, and nobody else', async () => {
    const ctx = withActor(a.adminCtx, { id: 'apikey:1', channel: 'mcp' });
    const { id } = await proposeRsvp(ctx);
    await expectNoAccess(b.admin, id);
    await expectNoAccess(b.planner, id);
    await expectNoAccess({ ...a.admin, id: 'apikey:1', channel: 'mcp' }, id);
    expect(await confirmProposal({ ...a.admin, id: 'someone-else' }, id)).toMatchObject({ status: 'executed' });

    const second = await proposeRsvp(ctx);
    expect(await confirmProposal(a.planner, second.id)).toMatchObject({ status: 'executed' });
  });

  it("refuses a couple for the planner's payments, even from MCP", async () => {
    const invoice = await createInvoice();
    const id = await propose(withActor(a.plannerCtx, { id: 'apikey:2', channel: 'mcp' }), 'record_invoice_payment', {
      invoiceId: invoice.id,
      amount: 10,
      paymentDate: '2026-12-01',
    });
    await expectNoAccess(a.admin, id);
    await expectNoAccess(b.planner, id);
  });
});

describe('rejecting', () => {
  it('blocks a later confirmation', async () => {
    const { id, family } = await proposeRsvp();
    expect(await rejectProposal(a.admin, id)).toEqual({ status: 'rejected', proposalId: id, alreadyDecided: false });
    expect(await confirmProposal(a.admin, id)).toEqual({ status: 'rejected', proposalId: id, alreadyDecided: true });
    expect(await attendance(family.id)).toEqual([null, null]);
  });

  it('reports the outcome of a proposal already executed or overdue', async () => {
    const executed = await proposeRsvp();
    await confirmProposal(a.admin, executed.id);
    expect(await rejectProposal(a.admin, executed.id)).toMatchObject({ status: 'executed', alreadyDecided: true });

    const overdue = await proposeRsvp();
    await expire(overdue.id);
    expect(await rejectProposal(a.admin, overdue.id)).toEqual({ status: 'expired', proposalId: overdue.id });
  });
});

describe('codes', () => {
  const wrongCode = (...codes: string[]) => {
    for (let i = 0; ; i++) {
      const candidate = String(i).padStart(4, '0');
      if (!codes.includes(candidate)) return candidate;
    }
  };

  it('decides the proposal the code belongs to', async () => {
    const [first, second] = [await proposeRsvp(), await proposeRsvp()];
    const codes = [await issueCode(first.id), await issueCode(second.id)];
    for (const code of codes) expect(code).toMatch(/^\d{4}$/);
    expect(codes[0]).not.toBe(codes[1]);

    expect(await decideByCode(a.admin, codes[1], 'confirm')).toMatchObject({ status: 'executed', proposalId: second.id });
    expect(await decideByCode(a.admin, codes[0], 'reject')).toMatchObject({ status: 'rejected', proposalId: first.id });
    expect(await decideByCode(a.admin, codes[0], 'confirm')).toEqual({ status: 'not_found' });
  });

  it('is useless to anyone else', async () => {
    const { id } = await proposeRsvp();
    const code = await issueCode(id);
    expect(await decideByCode({ ...a.admin, id: 'another-admin' }, code, 'confirm')).toEqual({ status: 'not_found' });
    expect(await decideByCode({ ...a.admin, weddingId: b.weddingId }, code, 'confirm')).toEqual({ status: 'not_found' });
    expect(await decideByCode(b.admin, code, 'confirm')).toEqual({ status: 'not_found' });
    expect(await row(id)).toMatchObject({ status: 'PENDING', code_attempts: 0 });
  });

  it('locks every pending proposal after five wrong codes, counting parallel guesses', async () => {
    const [first, second] = [await proposeRsvp(), await proposeRsvp()];
    const codes = [await issueCode(first.id), await issueCode(second.id)];
    const wrong = wrongCode(...codes);

    expect(await decideByCode(a.admin, wrong, 'confirm')).toEqual({ status: 'invalid_code', attemptsLeft: 4 });
    const guesses = await Promise.all(Array.from({ length: 6 }, () => decideByCode(a.admin, wrong, 'confirm')));
    expect(guesses.filter((g) => g.status === 'invalid_code')).toHaveLength(3);
    expect(guesses.filter((g) => g.status === 'locked')).toHaveLength(3);

    for (const code of codes) expect(await decideByCode(a.admin, code, 'confirm')).toEqual({ status: 'locked' });
    await expect(issueCode(first.id)).rejects.toThrow();
    expect(await row(first.id)).toMatchObject({ status: 'PENDING', code_attempts: 5 });
    expect(await attendance(first.family.id)).toEqual([null, null]);
  });

  it('reports a late code as expired', async () => {
    const { id } = await proposeRsvp();
    const code = await issueCode(id);
    await expire(id);
    expect(await decideByCode(a.admin, code, 'confirm')).toEqual({ status: 'expired', proposalId: id });
    await expect(issueCode(id)).rejects.toThrow();
  });
});

describe('cleanup', () => {
  it('expires overdue proposals and erases content after 90 days, keeping the audit row', async () => {
    const [fresh, overdue, old] = [await proposeRsvp(), await proposeRsvp(), await proposeRsvp()];
    await expire(overdue.id);
    await issueCode(old.id);
    await confirmProposal(a.admin, old.id);
    await prisma.agentActionProposal.update({
      where: { id: old.id },
      data: { created_at: new Date(Date.now() - 91 * 24 * 60 * 60 * 1000) },
    });

    const metrics = await cleanUpProposals();
    expect(metrics.expired).toBeGreaterThanOrEqual(1);
    expect(metrics.erased).toBeGreaterThanOrEqual(1);

    expect(await row(fresh.id)).toMatchObject({ status: 'PENDING', payload: expect.anything() });
    expect(await row(overdue.id)).toMatchObject({ status: 'EXPIRED', payload: expect.anything() });
    expect(await row(old.id)).toMatchObject({
      status: 'EXECUTED',
      actor_id: a.admin.id,
      decided_by: a.admin.id,
      payload: null,
      preview: null,
      result: null,
      code_hash: null,
    });
    expect(await confirmProposal(a.admin, old.id)).toMatchObject({ status: 'executed', result: null });
  });
});

describe('recordInvoicePayment', () => {
  it('still opens its own transaction when called without a client', async () => {
    const invoice = await createInvoice(100);
    const result = await recordInvoicePayment(a.plannerId, invoice.id, { amount: 100, paymentDate: new Date() });
    expect(result).toMatchObject({ totalPaid: 100, newStatus: 'PAID' });
    await expect(
      recordInvoicePayment(b.plannerId, invoice.id, { amount: 1, paymentDate: new Date() }),
    ).rejects.toThrow('not found');
  });
});

describe('RSVP of seated guests', () => {
  it('does not apply a proposal for a guest seated after it was made', async () => {
    const { id, family } = await proposeRsvp();
    const table = await createTable(8);
    await prisma.familyMember.update({ where: { id: family.members[0].id }, data: { table_id: table.id } });

    const result = await confirmProposal(a.admin, id);

    expect(result).toMatchObject({ status: 'stale', reason: 'rsvp_seated' });
    expect(await attendance(family.id)).toEqual([null, null]);
  });
});
