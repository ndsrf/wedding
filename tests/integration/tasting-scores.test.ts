/**
 * Integration tests - a photo uploaded before rating a dish is stored as a row
 * with score 0, which must not count as a rating.
 */

import { randomUUID } from 'crypto';
import { NextRequest } from 'next/server';
import { prisma } from '@/lib/db/prisma';
import { getAllDishesForWedding } from '@/lib/tasting/api-handlers';
import { GET } from '@/app/(public)/api/tasting/[token]/route';
import { POST as rate } from '@/app/(public)/api/tasting/[token]/score/route';
import { DELETE as removePhoto } from '@/app/(public)/api/tasting/[token]/score/image/route';

jest.mock('@/lib/storage', () => ({ uploadFile: jest.fn(), deleteFile: jest.fn().mockResolvedValue(undefined) }));
jest.mock('@/lib/email/resend', () => ({}));
jest.mock('next-intl/server', () => ({ getTranslations: jest.fn() }));

let plannerId: string;
let weddingId: string;
let dishId: string;
let rater: { id: string; magic_token: string };
let photographer: { id: string; magic_token: string };

const params = (token: string) => ({ params: Promise.resolve({ token }) });
const request = (method: string, body?: unknown) =>
  new NextRequest('http://localhost/api/tasting', { method, ...(body ? { body: JSON.stringify(body) } : {}) });
const row = () =>
  prisma.tastingScore.findUnique({
    where: { participant_id_dish_id: { participant_id: photographer.id, dish_id: dishId } },
  });
const publicDish = async () => {
  const response = await GET(request('GET'), params(rater.magic_token));
  return (await response.json()).data.menu.sections[0].dishes[0];
};

beforeAll(async () => {
  ({ id: plannerId } = await prisma.weddingPlanner.create({
    data: { name: 'Tasting Planner', email: `tasting-${randomUUID()}@test.com`, auth_provider: 'GOOGLE', created_by: 'test' },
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
  const menu = await prisma.tastingMenu.create({
    data: {
      wedding_id: weddingId,
      title: 'Menu',
      status: 'OPEN',
      participants: { create: [{ name: 'Ana' }, { name: 'Leo' }] },
      sections: { create: { name: 'Mains', order: 0, dishes: { create: { name: 'Fish', order: 0 } } } },
    },
    include: { participants: { orderBy: { name: 'asc' } }, sections: { include: { dishes: true } } },
  });
  [rater, photographer] = menu.participants;
  dishId = menu.sections[0].dishes[0].id;
  await prisma.tastingScore.create({ data: { participant_id: rater.id, dish_id: dishId, score: 8 } });
});

beforeEach(async () => {
  await prisma.tastingScore.deleteMany({ where: { participant_id: photographer.id } });
  await prisma.tastingScore.create({
    data: { participant_id: photographer.id, dish_id: dishId, score: 0, image_url: '/photo.jpg' },
  });
});

afterAll(async () => {
  await prisma.wedding.deleteMany({ where: { planner_id: plannerId } });
  await prisma.weddingPlanner.delete({ where: { id: plannerId } });
  await prisma.$disconnect();
});

it('leaves the photo out of the averages and counts, but keeps it', async () => {
  const dish = await publicDish();
  expect(dish).toMatchObject({ average_score: 8, score_count: 1 });
  expect(dish.scores).toEqual(expect.arrayContaining([expect.objectContaining({ image_url: '/photo.jpg' })]));
  expect(await getAllDishesForWedding(weddingId)).toEqual([
    expect.objectContaining({ average_score: 8, score_count: 1 }),
  ]);
});

it('is replaced by a later rating, keeping the photo', async () => {
  await rate(request('POST', { dish_id: dishId, score: 6 }), params(photographer.magic_token));

  expect(await row()).toMatchObject({ score: 6, image_url: '/photo.jpg' });
  expect(await publicDish()).toMatchObject({ average_score: 7, score_count: 2 });
});

it('drops the empty row when the photo is removed', async () => {
  await removePhoto(request('DELETE', { dish_id: dishId }), params(photographer.magic_token));

  expect(await row()).toBeNull();
});
