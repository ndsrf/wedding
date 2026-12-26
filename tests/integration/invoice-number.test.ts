/**
 * Integration test - invoice numbers are unique per planner, not globally.
 */

import { randomUUID } from 'crypto';
import { prisma } from '@/lib/db/prisma';

const plannerIds: string[] = [];

beforeAll(async () => {
  for (const name of ['One', 'Two']) {
    const planner = await prisma.weddingPlanner.create({
      data: { name, email: `invoice-${randomUUID()}@test.com`, auth_provider: 'GOOGLE', created_by: 'test' },
    });
    plannerIds.push(planner.id);
  }
});

afterAll(async () => {
  await prisma.invoice.deleteMany({ where: { planner_id: { in: plannerIds } } });
  await prisma.weddingPlanner.deleteMany({ where: { id: { in: plannerIds } } });
  await prisma.$disconnect();
});

it('lets two planners use the same invoice number, but not one planner twice', async () => {
  const invoice_number = `FAC-${randomUUID()}`;
  const create = (planner_id: string) =>
    prisma.invoice.create({ data: { planner_id, invoice_number, subtotal: 100, total: 100 } });

  await create(plannerIds[0]);
  await expect(create(plannerIds[1])).resolves.toMatchObject({ invoice_number });
  await expect(create(plannerIds[0])).rejects.toMatchObject({ code: 'P2002' });
});
