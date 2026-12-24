/**
 * Integration tests - NupciBot tool behaviour that depends on stored data:
 * invoice totals, seat counting and name matching.
 */

import { randomUUID } from 'crypto';
import { prisma } from '@/lib/db/prisma';
import { callHandler, type ToolContext } from '@/lib/ai/tool-handlers';

process.env.NEXTAUTH_SECRET ??= 'test-secret';

let plannerId: string;
let weddingId: string;
let otherWeddingId: string;
let ctx: ToolContext;

async function createWedding() {
  const { id } = await prisma.wedding.create({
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
  return id;
}

function createFamily(name: string, members: string[], wedding = weddingId) {
  return prisma.family.create({
    data: {
      wedding_id: wedding,
      name,
      magic_token: randomUUID(),
      members: { create: members.map((member) => ({ name: member, type: 'ADULT', attending: true })) },
    },
  });
}

type Result = Record<string, unknown> & {
  error?: string;
  status?: string;
  message?: string;
  preview?: { subject: string; changes: Array<{ label: string }>; warnings?: unknown[] };
};

const call = async (tool: string, args: Record<string, unknown> = {}) =>
  (await callHandler(tool, ctx, args)) as Result;

const rsvp = (familyName: string, ...names: string[]) =>
  call('update_family_rsvp', {
    familyName,
    memberUpdates: names.map((memberName) => ({ memberName, attending: false })),
  });

const labels = (result: Result) => result.preview?.changes.map((c) => c.label).sort();

beforeAll(async () => {
  ({ id: plannerId } = await prisma.weddingPlanner.create({
    data: { name: 'Tool Planner', email: `tools-${randomUUID()}@test.com`, auth_provider: 'GOOGLE', created_by: 'test' },
  }));
  weddingId = await createWedding();
  otherWeddingId = await createWedding();
  ctx = { role: 'wedding_admin', weddingId, plannerId, actor: { id: `admin-${randomUUID()}`, channel: 'web' } };

  await createFamily('García López', ['Rosa García']);
  await createFamily('Garcia Ruiz', ['Elena Garcia']);
  await createFamily('Peña', ['Luis Peña']);
  await createFamily('Peñalver', ['Eva Peñalver']);
  await createFamily('Núñez', ['Marta Núñez', 'Julián Núñez', 'Ana María Núñez', 'Ana Núñez Soler']);
  await createFamily('Ibáñez', ['Sara Ibáñez'], otherWeddingId);
});

afterAll(async () => {
  await prisma.agentActionProposal.deleteMany({ where: { wedding_id: { in: [weddingId, otherWeddingId] } } });
  await prisma.invoice.deleteMany({ where: { planner_id: plannerId } });
  await prisma.wedding.deleteMany({ where: { planner_id: plannerId } });
  await prisma.weddingPlanner.delete({ where: { id: plannerId } });
  await prisma.$disconnect();
});

describe('get_wedding_invoices', () => {
  it('reports the stored totals, with tax and discount', async () => {
    const quote = await prisma.quote.create({
      data: {
        planner_id: plannerId, couple_names: 'Ana & Leo', subtotal: 2000, total: 2420,
        converted_to_wedding_id: weddingId,
      },
    });
    await prisma.invoice.create({
      data: {
        planner_id: plannerId, quote_id: quote.id, invoice_number: `INV-${randomUUID()}`, status: 'PARTIAL',
        subtotal: 2000, tax_rate: 21, tax_amount: 420, total: 2420, amount_paid: 500,
        line_items: { create: { name: 'Coordination', quantity: 1, unit_price: 2000, total: 2000 } },
        payments: { create: { amount: 500, method: 'CASH', payment_date: new Date('2027-01-10') } },
      },
    });

    expect(await callHandler('get_wedding_invoices', ctx)).toEqual([
      expect.objectContaining({ total: 2420, paid: 500, outstanding: 1920, lineItemCount: 1, paymentCount: 1 }),
    ]);
  });
});

describe('suggest_tables_for_family', () => {
  it("counts the couple's two seats, like assign_family_to_table", async () => {
    await createFamily('Duo', ['Uno Duo', 'Dos Duo']);
    const couple = await prisma.table.create({ data: { wedding_id: weddingId, number: 1, capacity: 3 } });
    await prisma.table.create({ data: { wedding_id: weddingId, number: 2, capacity: 2 } });
    await prisma.wedding.update({ where: { id: weddingId }, data: { couple_table_id: couple.id } });

    const result = await call('suggest_tables_for_family', { familyName: 'Duo' });
    expect((result.suggestions as Array<{ tableNumber: number }>).map((s) => s.tableNumber)).toEqual([2]);
  });

  it('does not count members already at a table twice', async () => {
    const wedding = await createWedding();
    const family = await createFamily('Trio', ['Uno Trio', 'Dos Trio', 'Tres Trio'], wedding);
    const table = await prisma.table.create({ data: { wedding_id: wedding, number: 1, capacity: 5 } });
    await prisma.wedding.update({ where: { id: wedding }, data: { couple_table_id: table.id } });
    await prisma.familyMember.updateMany({
      where: { family_id: family.id, name: { in: ['Uno Trio', 'Dos Trio'] } },
      data: { table_id: table.id },
    });

    const context = { ...ctx, weddingId: wedding };
    const suggested = (await callHandler('suggest_tables_for_family', context, { familyName: 'Trio' })) as Result;
    expect(suggested.suggestions).toEqual([
      expect.objectContaining({ tableNumber: 1, currentOccupancy: 4, availableSeats: 1, familyMembersAlreadyAtTable: 2 }),
    ]);
    const assigned = (await callHandler('assign_family_to_table', context, { familyName: 'Trio', tableNumber: 1 })) as Result;
    expect(assigned.error).toBeUndefined();
    expect(labels(assigned)).toEqual(['Tres Trio']);
  });
});

describe('get_tasting_scores', () => {
  it('does not treat a photo or note without a rating as a score of 0', async () => {
    const wedding = await createWedding();
    const menu = await prisma.tastingMenu.create({
      data: {
        wedding_id: wedding,
        title: 'Menu',
        participants: { create: [{ name: 'Ana' }, { name: 'Leo' }, { name: 'Mar' }] },
        sections: { create: { name: 'Mains', order: 0, dishes: { create: [{ name: 'Fish', order: 0 }, { name: 'Rice', order: 1 }] } } },
      },
      include: { participants: { orderBy: { name: 'asc' } }, sections: { include: { dishes: { orderBy: { order: 'asc' } } } } },
    });
    const [ana, leo, mar] = menu.participants;
    const [fish, rice] = menu.sections[0].dishes;
    await prisma.tastingScore.createMany({
      data: [
        { participant_id: ana.id, dish_id: fish.id, score: 8 },
        { participant_id: leo.id, dish_id: fish.id, score: 0, image_url: '/photo.jpg' },
        { participant_id: mar.id, dish_id: fish.id, score: 0, notes: 'Cold' },
        { participant_id: leo.id, dish_id: rice.id, score: 0, image_url: '/rice.jpg' },
      ],
    });

    const [round] = (await callHandler('get_tasting_scores', { ...ctx, weddingId: wedding })) as unknown as Array<{
      overallAverageScore: number;
      sections: Array<{ dishes: Array<{ averageScore: number | null; responseCount: number; scores: unknown[] }> }>;
    }>;
    const [fishResult, riceResult] = round.sections[0].dishes;
    expect(round.overallAverageScore).toBe(8);
    expect(fishResult).toMatchObject({ averageScore: 8, responseCount: 1 });
    expect(fishResult.scores).toEqual(expect.arrayContaining([
      { participant: 'Ana', score: 8, notes: null },
      { participant: 'Mar', score: null, notes: 'Cold' },
    ]));
    expect(fishResult.scores).toHaveLength(2);
    expect(riceResult).toMatchObject({ averageScore: null, responseCount: 0, scores: [] });
  });
});

describe('family name search', () => {
  it.each(['update_family_rsvp', 'assign_family_to_table', 'suggest_tables_for_family'])(
    '%s ignores case and accents',
    async (tool) => {
      const extra = { update_family_rsvp: { attending: false }, assign_family_to_table: { tableNumber: 2, memberNames: ['Marta Núñez'] } }[tool];
      const result = await call(tool, { familyName: 'NUNEZ', ...extra });
      expect(result.error).toBeUndefined();
      expect(result.status).not.toBe('ambiguous');
    },
  );

  it.each(['García', 'garcia'])('asks which family is meant by "%s", accented or not', async (familyName) => {
    const result = await call('suggest_tables_for_family', { familyName });
    expect(result.status).toBe('ambiguous');
    expect((result.families as Array<{ name: string }>).map((f) => f.name).sort()).toEqual(['Garcia Ruiz', 'García López']);
  });

  it('does not let an exact match win over other substring matches', async () => {
    expect((await call('suggest_tables_for_family', { familyName: 'pena' })).status).toBe('ambiguous');
  });

  it('stays inside the wedding', async () => {
    expect((await call('suggest_tables_for_family', { familyName: 'Ibanez' })).error).toContain('No family found');
  });
});

describe('update_family_rsvp member names', () => {
  it('accepts a first name and missing accents, and previews full names', async () => {
    const result = await rsvp('Núñez', 'marta', 'Julian Nunez');
    expect(labels(result)).toEqual(['Julián Núñez', 'Marta Núñez']);
    expect(result.preview?.warnings).toBeUndefined();
  });

  it('accepts several whole words', async () => {
    expect(labels(await rsvp('Núñez', 'Ana Maria'))).toEqual(['Ana María Núñez']);
  });

  it('does not guess between several members, and proposes nothing', async () => {
    const before = await prisma.agentActionProposal.count({ where: { wedding_id: weddingId } });
    const result = await rsvp('Núñez', 'Marta', 'Ana');
    expect(result.status).toBe('ambiguous');
    expect(result.message).toContain('Ana María Núñez');
    expect(result.message).toContain('Ana Núñez Soler');
    expect(await prisma.agentActionProposal.count({ where: { wedding_id: weddingId } })).toBe(before);
  });

  it('does not match part of a word', async () => {
    const result = await rsvp('Núñez', 'Mart');
    expect(result.error).toContain('Mart');
    expect(result.error).toContain('Marta Núñez, ');
  });

  it('proposes the names it found and lists the members for the ones it did not', async () => {
    const result = await rsvp('Núñez', 'Marta', 'Zoe');
    expect(labels(result)).toEqual(['Marta Núñez']);
    expect(result.preview?.warnings).toEqual([{ code: 'members_not_found', names: ['Zoe'] }]);
    expect(result.message).toContain('Julián Núñez');
  });

  it('refuses contradicting values for one member', async () => {
    const result = await call('update_family_rsvp', {
      familyName: 'Núñez',
      memberUpdates: [{ memberName: 'Marta', attending: true }, { memberName: 'Marta Núñez', attending: false }],
    });
    expect(result.error).toContain('Marta Núñez');
  });
});

describe('names that decide who is left out', () => {
  it('does not answer for the family when an exception is misspelled', async () => {
    const result = await call('update_family_rsvp', {
      familyName: 'Núñez',
      attending: false,
      memberUpdates: [{ memberName: 'Jhulian', attending: true }],
    });
    expect(result.preview).toBeUndefined();
    expect(result.error).toContain('Julián Núñez');
  });

  it('seats members by first name, and asks when it is not clear who', async () => {
    await prisma.table.create({ data: { wedding_id: weddingId, number: 77, capacity: 10 } });
    const seat = (...memberNames: string[]) =>
      call('assign_family_to_table', { familyName: 'Nunez', tableNumber: 77, memberNames });
    expect(labels(await seat('marta', 'Julian'))).toEqual(['Julián Núñez', 'Marta Núñez']);
    expect(await seat('Ana')).toMatchObject({ status: 'ambiguous' });
    expect((await seat('Marta', 'Zoe')).preview?.warnings).toEqual([{ code: 'members_not_seatable', names: ['Zoe'] }]);
  });
});
