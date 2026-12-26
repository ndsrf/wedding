/**
 * Unit tests for the approval tools and add_reminder in src/lib/ai/tool-handlers.ts.
 *
 * update_family_rsvp, assign_family_to_table and record_invoice_payment never
 * write: they validate the request and create a proposal that a human commits
 * elsewhere. The commit itself is covered against a real database in
 * tests/integration/agent-proposals.test.ts.
 */

jest.mock('@/lib/db/prisma', () => ({
  prisma: {
    family: { findMany: jest.fn() },
    familyMember: { updateMany: jest.fn() },
    table: { findUnique: jest.fn() },
    invoice: { findFirst: jest.fn() },
    wedding: { findUnique: jest.fn() },
    checklistSection: { findFirst: jest.fn() },
    checklistTask: { findFirst: jest.fn() },
    agentActionProposal: { create: jest.fn() },
    $transaction: jest.fn(),
  },
}));

jest.mock('@/lib/checklist/crud', () => ({ createSection: jest.fn(), createTask: jest.fn() }));

import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db/prisma';
import { createSection, createTask } from '@/lib/checklist/crud';
import {
  handleUpdateFamilyRsvp,
  handleAssignFamilyToTable,
  handleRecordInvoicePayment,
  handleAddReminder,
  callHandler,
  type ToolContext,
} from '@/lib/ai/tool-handlers';

const mockFamilyFindMany = prisma.family.findMany as jest.Mock;
const mockMemberUpdateMany = prisma.familyMember.updateMany as jest.Mock;
const mockTransaction = prisma.$transaction as jest.Mock;
const mockTableFindUnique = prisma.table.findUnique as jest.Mock;
const mockInvoiceFindFirst = prisma.invoice.findFirst as jest.Mock;
const mockWeddingFindUnique = prisma.wedding.findUnique as jest.Mock;
const mockSectionFindFirst = prisma.checklistSection.findFirst as jest.Mock;
const mockCreate = prisma.agentActionProposal.create as jest.Mock;
const mockCreateTask = createTask as jest.Mock;

const FAMILY_ID = 'family-1';
const ADMIN: ToolContext = {
  weddingId: 'wedding-1',
  role: 'wedding_admin',
  actor: { id: 'admin-1', channel: 'web', conversationId: 'conv-1' },
};
const PLANNER: ToolContext = { plannerId: 'planner-1', role: 'planner', actor: { id: 'user-1', channel: 'web' } };

beforeEach(() => {
  jest.resetAllMocks();
  mockCreate.mockImplementation(async ({ data }) => ({ id: 'proposal-1', ...data }));
});

function expectNothingWritten() {
  expect(mockMemberUpdateMany).not.toHaveBeenCalled();
  expect(mockTransaction).not.toHaveBeenCalled();
}

function expectNoProposal() {
  expect(mockCreate).not.toHaveBeenCalled();
  expectNothingWritten();
}

// ============================================================================
// update_family_rsvp
// ============================================================================

describe('handleUpdateFamilyRsvp', () => {
  const family = {
    id: FAMILY_ID,
    name: 'Smith Family',
    members: [
      { id: 'm1', name: 'John', attending: null },
      { id: 'm2', name: 'Elena', attending: true },
    ],
  };

  it('returns ambiguous with candidate ids when familyName matches multiple families', async () => {
    mockFamilyFindMany.mockResolvedValue([family, { ...family, id: 'family-2', name: 'Smith Cousins' }]);
    const result = await handleUpdateFamilyRsvp(ADMIN, { familyName: 'smith', attending: true });
    expect(result).toMatchObject({ status: 'ambiguous' });
    expect((result as { families: { id: string }[] }).families.map((f) => f.id)).toEqual([FAMILY_ID, 'family-2']);
    expectNoProposal();
  });

  it('disambiguates via familyId, bypassing the fuzzy name search', async () => {
    mockFamilyFindMany.mockResolvedValue([family]);
    await handleUpdateFamilyRsvp(ADMIN, { familyName: 'smith', familyId: FAMILY_ID, attending: true });
    expect(mockFamilyFindMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { wedding_id: 'wedding-1', id: FAMILY_ID } }),
    );
  });

  it('proposes nothing when a member whose RSVP would change is seated at a table', async () => {
    mockFamilyFindMany.mockResolvedValue([
      { ...family, members: [{ id: 'm2', name: 'Elena', attending: true, table_id: 't5', table: { number: 5 } }] },
    ]);
    const result = await handleUpdateFamilyRsvp(ADMIN, { familyName: 'smith', attending: false });
    expect(result).toMatchObject({ seatedMembers: [{ name: 'Elena', tableNumber: 5 }] });
    expectNoProposal();
  });

  it('proposes only the members that change, with the values they have now', async () => {
    mockFamilyFindMany.mockResolvedValue([family]);
    const result = await handleUpdateFamilyRsvp(ADMIN, { familyName: 'smith', attending: true });

    expect(result).toMatchObject({
      status: 'pending_approval',
      proposalId: 'proposal-1',
      preview: {
        subject: 'Smith Family',
        changes: [
          { label: 'John', from: { type: 'attendance', value: 'pending' }, to: { type: 'attendance', value: 'yes' } },
        ],
      },
    });
    expect(mockCreate.mock.calls[0][0].data).toMatchObject({
      tool_name: 'update_family_rsvp',
      wedding_id: 'wedding-1',
      planner_id: null,
      actor_id: 'admin-1',
      actor_role: 'wedding_admin',
      channel: 'web',
      conversation_id: 'conv-1',
      payload: {
        familyId: FAMILY_ID,
        members: [{ id: 'm1', name: 'John', expectedAttending: null, attending: true }],
      },
    });
    expectNothingWritten();
  });

  it('ignores a confirm argument: it still only proposes', async () => {
    mockFamilyFindMany.mockResolvedValue([family]);
    const result = await callHandler('update_family_rsvp', ADMIN, {
      familyName: 'smith',
      attending: false,
      confirm: true,
    });
    expect(result).toMatchObject({ status: 'pending_approval' });
    expectNothingWritten();
  });

  it('warns about names it could not find', async () => {
    mockFamilyFindMany.mockResolvedValue([family]);
    const result = await handleUpdateFamilyRsvp(ADMIN, {
      familyName: 'smith',
      memberUpdates: [{ memberName: 'john', attending: true }, { memberName: 'Zoe', attending: true }],
    });
    expect(result).toMatchObject({ preview: { warnings: [{ code: 'members_not_found', names: ['Zoe'] }] } });
  });

  it('says so instead of proposing when nothing would change', async () => {
    mockFamilyFindMany.mockResolvedValue([family]);
    const result = await handleUpdateFamilyRsvp(ADMIN, {
      familyName: 'smith',
      memberUpdates: [{ memberName: 'Elena', attending: true }],
    });
    expect(result).toMatchObject({ status: 'no_change' });
    expectNoProposal();
  });

  it('returns an error when no named members are found and there is no fallback', async () => {
    mockFamilyFindMany.mockResolvedValue([family]);
    const result = await handleUpdateFamilyRsvp(ADMIN, {
      familyName: 'smith',
      memberUpdates: [{ memberName: 'Nonexistent', attending: true }],
    });
    expect(result).toHaveProperty('error');
    expectNoProposal();
  });

  it('returns an error without a wedding in context', async () => {
    const result = await handleUpdateFamilyRsvp(
      { role: 'wedding_admin', actor: ADMIN.actor },
      { familyName: 'smith', attending: true },
    );
    expect(result).toEqual({ error: 'No wedding context available' });
    expect(mockFamilyFindMany).not.toHaveBeenCalled();
  });
});

// ============================================================================
// assign_family_to_table
// ============================================================================

describe('handleAssignFamilyToTable', () => {
  const family = {
    id: FAMILY_ID,
    name: 'Smith Family',
    members: [
      { id: 'm1', name: 'John', attending: true, table_id: 't5', table: { number: 5 } },
      { id: 'm2', name: 'Elena', attending: true, table_id: 't2', table: { number: 2 } },
      { id: 'm3', name: 'Leo', attending: false, table_id: null, table: null },
    ],
  };
  const table = (capacity: number, guests: string[], coupleTableId: string | null = null) => ({
    id: 't5',
    capacity,
    assigned_guests: guests.map((id) => ({ id })),
    wedding: { couple_table_id: coupleTableId },
  });

  beforeEach(() => mockFamilyFindMany.mockResolvedValue([family]));

  it('fails without proposing when the table lacks capacity', async () => {
    mockTableFindUnique.mockResolvedValue(table(1, ['m1']));
    expect(await handleAssignFamilyToTable(ADMIN, { familyName: 'smith', tableNumber: 5 })).toHaveProperty('error');
    expectNoProposal();
  });

  it('does not count members already at the table twice', async () => {
    mockTableFindUnique.mockResolvedValue(table(2, ['m1']));
    const result = await handleAssignFamilyToTable(ADMIN, { familyName: 'smith', tableNumber: 5 });
    expect(result).toMatchObject({
      status: 'pending_approval',
      preview: { changes: [{ label: 'Elena', from: { type: 'table', number: 2 }, to: { type: 'table', number: 5 } }] },
    });
    expect(mockCreate.mock.calls[0][0].data.payload).toEqual({
      familyId: FAMILY_ID,
      tableId: 't5',
      tableNumber: 5,
      members: [{ id: 'm2', name: 'Elena', expectedTableId: 't2' }],
    });
    expectNothingWritten();
  });

  it("counts the couple's two seats", async () => {
    mockTableFindUnique.mockResolvedValue(table(3, ['m1'], 't5'));
    expect(await handleAssignFamilyToTable(ADMIN, { familyName: 'smith', tableNumber: 5 })).toHaveProperty('error');
    expectNoProposal();
  });

  it('says so instead of proposing when everyone is already there', async () => {
    mockTableFindUnique.mockResolvedValue(table(10, ['m1']));
    const result = await handleAssignFamilyToTable(ADMIN, { familyName: 'smith', tableNumber: 5, memberNames: ['John'] });
    expect(result).toMatchObject({ status: 'no_change' });
    expectNoProposal();
  });

  it('warns about requested members who are not attending', async () => {
    mockTableFindUnique.mockResolvedValue(table(10, ['m1']));
    const result = await handleAssignFamilyToTable(ADMIN, {
      familyName: 'smith',
      tableNumber: 5,
      memberNames: ['Elena', 'Leo'],
    });
    expect(result).toMatchObject({ preview: { warnings: [{ code: 'members_not_seatable', names: ['Leo'] }] } });
  });
});

// ============================================================================
// record_invoice_payment
// ============================================================================

describe('handleRecordInvoicePayment', () => {
  const args = { invoiceId: 'inv-1', amount: 300, paymentDate: '2026-01-01' };
  const invoice = {
    invoice_number: 'INV-001',
    currency: 'EUR',
    status: 'ISSUED',
    total: new Prisma.Decimal(1000),
    amount_paid: new Prisma.Decimal(200),
  };

  it.each([
    ['a non-positive amount', { amount: 0 }],
    ['a fraction of a cent', { amount: 10.005 }],
    ['an amount the column cannot hold', { amount: Infinity }],
    ['an invalid date', { paymentDate: 'soon' }],
    ['an unknown method', { method: 'CHEQUE' }],
  ])('rejects %s before touching the database', async (_name, override) => {
    expect(await handleRecordInvoicePayment(PLANNER, { ...args, ...override })).toHaveProperty('error');
    expect(mockInvoiceFindFirst).not.toHaveBeenCalled();
  });

  it('proposes with the current balance and no warning', async () => {
    mockInvoiceFindFirst.mockResolvedValue(invoice);
    const result = await handleRecordInvoicePayment(PLANNER, args);

    expect(result).toMatchObject({
      status: 'pending_approval',
      preview: {
        subject: 'INV-001',
        changes: expect.arrayContaining([
          {
            label: 'Outstanding',
            labelKey: 'outstanding',
            from: { type: 'money', amount: '800.00', currency: 'EUR' },
            to: { type: 'money', amount: '500.00', currency: 'EUR' },
          },
        ]),
      },
    });
    expect((result as { preview: object }).preview).not.toHaveProperty('warnings');
    expect(mockCreate.mock.calls[0][0].data).toMatchObject({
      planner_id: 'planner-1',
      wedding_id: null,
      payload: {
        amount: 300,
        method: 'BANK_TRANSFER',
        expected: { status: 'ISSUED', currency: 'EUR', total: '1000.00', amountPaid: '200.00' },
      },
    });
    expectNothingWritten();
  });

  it('warns about an overpayment', async () => {
    mockInvoiceFindFirst.mockResolvedValue(invoice);
    const result = await handleRecordInvoicePayment(PLANNER, { ...args, amount: 900 });
    expect(result).toMatchObject({
      preview: { warnings: [{ code: 'overpayment', amount: '100.00', currency: 'EUR' }] },
    });
  });

  it('refuses a cancelled invoice', async () => {
    mockInvoiceFindFirst.mockResolvedValue({ ...invoice, status: 'CANCELLED' });
    expect(await handleRecordInvoicePayment(PLANNER, args)).toEqual({
      error: 'Cannot record payment on a cancelled invoice',
    });
    expectNoProposal();
  });
});

// ============================================================================
// All approval tools
// ============================================================================

it.each([
  ['update_family_rsvp', ADMIN, { familyName: 'smith', attending: true }],
  ['assign_family_to_table', ADMIN, { familyName: 'smith', tableNumber: 5 }],
  ['record_invoice_payment', PLANNER, { invoiceId: 'inv-1', amount: 10, paymentDate: '2026-01-01' }],
])('%s refuses to run without an actor', async (tool, ctx, args) => {
  expect(await callHandler(tool, { ...ctx, actor: undefined }, args)).toHaveProperty('error');
  expectNoProposal();
});

// ============================================================================
// add_reminder
// ============================================================================

describe('handleAddReminder', () => {
  beforeEach(() => {
    mockWeddingFindUnique.mockResolvedValue({ wedding_date: new Date('2026-06-15'), default_language: 'EN' });
    mockSectionFindFirst.mockResolvedValue({ id: 'section-1', order: 1 });
    mockCreateTask.mockImplementation(async (task) => ({ id: 'task-1', ...task }));
  });

  it.each(['two weeks before', 'WEDDING_DATE-', 'WEDDING_DATE+999999999999'])(
    'reports an invalid dueDateRelative (%s) instead of dropping it',
    async (dueDateRelative) => {
      const result = await handleAddReminder(ADMIN, { title: 'Call florist', dueDateRelative });
      expect(result).toHaveProperty('error');
      expect(mockCreateTask).not.toHaveBeenCalled();
      expect(createSection).not.toHaveBeenCalled();
    },
  );

  it('writes immediately with a valid one', async () => {
    const result = await handleAddReminder(ADMIN, { title: 'Call florist', dueDateRelative: 'WEDDING_DATE-14' });
    expect(result).toMatchObject({ status: 'success', task: { dueDate: '2026-06-01T00:00:00.000Z' } });
  });
});

// ============================================================================
// Dispatcher
// ============================================================================

describe('callHandler', () => {
  it('throws for an unknown tool name', async () => {
    await expect(callHandler('not_a_real_tool', { role: 'planner' })).rejects.toThrow('Unknown tool: not_a_real_tool');
  });
});
