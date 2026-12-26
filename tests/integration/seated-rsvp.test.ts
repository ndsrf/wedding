/**
 * Integration test - bulk edits never change the RSVP of a seated guest.
 */

import { randomUUID } from 'crypto';
import { prisma } from '@/lib/db/prisma';
import { bulkUpdateGuestsHandler } from '@/lib/guests/api-handlers';
import { updateFamily } from '@/lib/guests/crud';

let plannerId: string;
let weddingId: string;
let familyId: string;

beforeAll(async () => {
  const tag = randomUUID();
  ({ id: plannerId } = await prisma.weddingPlanner.create({
    data: { name: 'Seated Planner', email: `seated-${tag}@test.com`, auth_provider: 'GOOGLE', created_by: 'test' },
  }));
  ({ id: weddingId } = await prisma.wedding.create({
    data: {
      planner_id: plannerId,
      couple_names: 'A & B',
      wedding_date: new Date('2027-06-01'),
      wedding_time: '18:00',
      location: 'Test',
      rsvp_cutoff_date: new Date('2027-05-01'),
      created_by: 'test',
    },
  }));
  const table = await prisma.table.create({ data: { wedding_id: weddingId, number: 5, capacity: 8 } });
  ({ id: familyId } = await prisma.family.create({
    data: {
      wedding_id: weddingId,
      name: 'Smith',
      magic_token: randomUUID(),
      members: {
        create: [
          { name: 'John', type: 'ADULT', attending: true, table_id: table.id },
          { name: 'Elena', type: 'ADULT', attending: null },
        ],
      },
    },
  }));
});

afterAll(async () => {
  await prisma.weddingPlanner.delete({ where: { id: plannerId } });
  await prisma.$disconnect();
});

const attendance = async () =>
  (await prisma.familyMember.findMany({ where: { family_id: familyId }, orderBy: { name: 'asc' } })).map((m) => m.attending);

it('refuses the whole edit, naming the seated guest and table', async () => {
  const res = await bulkUpdateGuestsHandler(weddingId, { family_ids: [familyId], updates: { set_all_not_attending: true } });

  expect(res.status).toBe(409);
  expect((await res.json()).error).toMatchObject({
    code: 'GUEST_SEATED',
    details: { members: [{ name: 'John', tableNumber: 5 }] },
  });
  expect(await attendance()).toEqual([null, true]);
});

it('allows an edit that leaves the seated guest’s RSVP as it is', async () => {
  const res = await bulkUpdateGuestsHandler(weddingId, { family_ids: [familyId], updates: { rsvp_status: 'submitted' } });

  expect(res.status).toBe(200);
  expect(await attendance()).toEqual([true, true]);
});

it('checks single-family edits against the locked rows', async () => {
  const [john] = await prisma.familyMember.findMany({ where: { family_id: familyId, name: 'John' } });

  await expect(
    updateFamily(familyId, weddingId, { members: [{ id: john.id, attending: false }] }, 'admin-1'),
  ).rejects.toMatchObject({ members: [{ name: 'John', tableNumber: 5 }] });
});
