/**
 * Integration tests - which phone numbers a wedding admin may use.
 */

import { randomUUID } from 'crypto';
import { resolveAdminPhoneUpdate } from '@/lib/admin-phone';
import { prisma } from '@/lib/db/prisma';

let plannerId: string;
const phone = `+346${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;

const createWedding = () =>
  prisma.wedding.create({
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
const createAdmin = (wedding_id: string, phone: string | null = null) =>
  prisma.weddingAdmin.create({
    data: { email: `p-${randomUUID()}@test.com`, name: 'Ana', auth_provider: 'GOOGLE', wedding_id, invited_by: plannerId, phone },
  });

beforeAll(async () => {
  ({ id: plannerId } = await prisma.weddingPlanner.create({
    data: { name: 'Phones', email: `phones-${randomUUID()}@test.com`, auth_provider: 'GOOGLE', created_by: 'test' },
  }));
});
afterAll(async () => {
  await prisma.weddingPlanner.delete({ where: { id: plannerId } });
  await prisma.$disconnect();
});

it('lets a couple share a phone, but not two weddings', async () => {
  const [ours, theirs] = [await createWedding(), await createWedding()];
  await createAdmin(ours.id, phone);
  const [partner, stranger] = [await createAdmin(ours.id), await createAdmin(theirs.id)];

  expect(await resolveAdminPhoneUpdate(partner.id, phone)).toEqual({ phone, conflict: false });
  expect(await resolveAdminPhoneUpdate(stranger.id, phone)).toEqual({ phone, conflict: true });
});
