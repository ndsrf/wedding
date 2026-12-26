/**
 * Unit tests for the order of families and members across guest screens
 */

import { compareNames, MEMBER_ORDER, memberCreatedAt, sortByName } from '@/lib/guests/ordering';
import { listGuestNamesHandler, listGuestsHandler } from '@/lib/guests/api-handlers';
import { prisma } from '@/lib/db/prisma';

jest.mock('@/lib/db/prisma', () => ({
  prisma: {
    family: { findMany: jest.fn() },
    weddingAdmin: { findMany: jest.fn() },
  },
}));

jest.mock('@/lib/cache/redis', () => ({
  ...jest.requireActual('@/lib/cache/redis'),
  getCached: jest.fn(),
  setCached: jest.fn(),
}));

const named = (...names: string[]) => names.map((name, i) => ({ id: `id-${i}`, name }));

describe('sortByName', () => {
  const sorted = (...names: string[]) => sortByName(named(...names)).map((f) => f.name);

  it('places accented names next to their plain spelling, not after Z', () => {
    expect(sorted('Zoe', 'Ángela B', 'Berta', 'Angela C', 'Angela A')).toEqual([
      'Angela A', 'Ángela B', 'Angela C', 'Berta', 'Zoe',
    ]);
  });

  it('ignores case and surrounding spaces, and orders numbers by value', () => {
    expect(sorted('mesa 10', ' Álvaro', 'Mesa 2', 'alba')).toEqual(['alba', ' Álvaro', 'Mesa 2', 'mesa 10']);
  });

  it('keeps ñ as its own letter after n', () => {
    expect(sorted('Ñíguez', 'Nuria', 'Olga')).toEqual(['Nuria', 'Ñíguez', 'Olga']);
  });

  it('treats the two spellings as equal and orders them by id', () => {
    expect(compareNames('Ángela', 'angela')).toBe(0);
    expect(sortByName([{ id: 'b', name: 'Angela' }, { id: 'a', name: 'Ángela' }]).map((f) => f.id))
      .toEqual(['a', 'b']);
  });
});

describe('member order', () => {
  it('gives members created together increasing creation times', () => {
    const start = new Date('2026-01-01T10:00:00.000Z');
    expect([0, 1, 2].map((i) => memberCreatedAt(start, i).getTime() - start.getTime())).toEqual([0, 1, 2]);
  });
});

describe('guest handlers ordering', () => {
  const families = named('Zapata', 'Ángela', 'Moreno', 'Angel').map((f) => ({
    ...f, members: [], gifts: [], tracking_events: [], labels: [],
  }));

  beforeEach(() => {
    jest.clearAllMocks();
    (prisma.weddingAdmin.findMany as jest.Mock).mockResolvedValue([]);
    (prisma.family.findMany as jest.Mock).mockImplementation(({ where }) =>
      // The page query asks for specific ids and gets them in database order
      Promise.resolve(where.id ? families.filter((f) => where.id.in.includes(f.id)) : families),
    );
  });

  it('orders by name across pages of the guest list', async () => {
    const page = async (number: number) => {
      const response = await listGuestsHandler('wedding', new URLSearchParams({ page: String(number), limit: '2' }));
      return (await response.json()).data;
    };

    const first = await page(1);
    const second = await page(2);

    expect(first.items.map((f: { name: string }) => f.name)).toEqual(['Angel', 'Ángela']);
    expect(second.items.map((f: { name: string }) => f.name)).toEqual(['Moreno', 'Zapata']);
    expect(second.pagination).toEqual({ page: 2, limit: 2, total: 4, totalPages: 2 });
    expect(prisma.family.findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({ include: expect.objectContaining({ members: expect.objectContaining({ orderBy: MEMBER_ORDER }) }) }),
    );
  });

  it('uses the same family and member order in the names grid', async () => {
    const response = await listGuestNamesHandler('wedding');

    expect((await response.json()).data.families.map((f: { name: string }) => f.name))
      .toEqual(['Angel', 'Ángela', 'Moreno', 'Zapata']);
    expect(prisma.family.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        select: expect.objectContaining({ members: expect.objectContaining({ orderBy: MEMBER_ORDER }) }),
      }),
    );
  });
});
