/**
 * Unit tests for the guest names grid: clipboard handling, grid operations,
 * change detection and the API handler that saves the changes
 */

import {
  buildGridValues,
  clearRange,
  getNameChanges,
  parseClipboard,
  pasteIntoGrid,
  readRange,
  serializeClipboard,
  sortRowOrder,
  type GridFamily,
} from '@/lib/guests/names-grid';
import { updateGuestNamesHandler } from '@/lib/guests/api-handlers';
import { prisma } from '@/lib/db/prisma';
import { revalidateRSVPPage } from '@/lib/cache/revalidate-rsvp';

jest.mock('@/lib/db/prisma', () => ({
  prisma: {
    wedding: { findUnique: jest.fn() },
    family: { findMany: jest.fn() },
    trackingEvent: { createMany: jest.fn() },
    $executeRaw: jest.fn(),
    $transaction: jest.fn(),
  },
}));

jest.mock('@/lib/cache/redis', () => ({
  ...jest.requireActual('@/lib/cache/redis'),
  getCached: jest.fn(),
  invalidateCache: jest.fn(),
  invalidateCachePattern: jest.fn(),
}));

jest.mock('@/lib/cache/revalidate-rsvp', () => ({ revalidateRSVPPage: jest.fn() }));

const families: GridFamily[] = [
  { id: 'a', name: 'Zapata', members: [{ id: 'a1', name: 'Zoe' }, { id: 'a2', name: 'Ana' }] },
  { id: 'b', name: 'Álvarez', members: [{ id: 'b1', name: 'Berta' }] },
  {
    id: 'c',
    name: 'Moreno',
    members: [{ id: 'c1', name: 'Carlos' }, { id: 'c2', name: 'Diana' }, { id: 'c3', name: 'Eva' }],
  },
];
const order = ['a', 'b', 'c'];

describe('clipboard', () => {
  it('parses Excel text, ignoring the final row terminator', () => {
    expect(parseClipboard('Ana\tLuis\r\nEva\t\r\n')).toEqual([['Ana', 'Luis'], ['Eva', '']]);
  });

  it('keeps empty cells at the end of a copied column', () => {
    expect(parseClipboard('Ana\r\n\r\n')).toEqual([['Ana'], ['']]);
    expect(parseClipboard('Ana\n\nEva')).toEqual([['Ana'], [''], ['Eva']]);
  });

  it('handles quoted fields and literal quotes', () => {
    expect(parseClipboard('"line1\nline2"\tx')).toEqual([['line1\nline2', 'x']]);
    expect(parseClipboard('"Pepe" García')).toEqual([['"Pepe" García']]);
    expect(parseClipboard('Juan "Juanito"')).toEqual([['Juan "Juanito"']]);
  });

  it('round-trips what it serialises', () => {
    const matrix = [['"Pepe"', 'a\tb'], ['', 'Eva']];
    expect(parseClipboard(serializeClipboard(matrix))).toEqual(matrix);
  });

  it.each([
    [[[''], ['Blas'], ['']]],
    [[['Ana'], ['']]],
    [[[''], ['']]],
    [[['']]],
    [[['Ana', ''], ['', '']]],
  ])('keeps empty trailing cells when copying within the grid: %j', (matrix) => {
    expect(parseClipboard(serializeClipboard(matrix))).toEqual(matrix);
  });

  it('copies a single value without a line break', () => {
    expect(serializeClipboard([['Ana']])).toBe('Ana');
  });

  it('returns nothing for empty text', () => {
    expect(parseClipboard('')).toEqual([]);
  });
});

describe('grid operations', () => {
  const values = buildGridValues(families);

  it('reads a column, with blanks where the family has no such member', () => {
    expect(readRange(values, order, { top: 0, bottom: 2, left: 2, right: 2 }))
      .toEqual([['Ana'], [''], ['Diana']]);
  });

  it('pastes a block over the selection and skips cells without a member', () => {
    const result = pasteIntoGrid(values, order, 4, { top: 0, bottom: 0, left: 2, right: 2 },
      [[' Anna '], ['Nobody'], ['Dina']]);

    expect(result.values.a[2]).toBe('Anna');
    expect(result.values.b).toEqual(['Álvarez', 'Berta']);
    expect(result.values.c[2]).toBe('Dina');
    expect(result.skipped).toBe(1);
    expect(result.range).toEqual({ top: 0, bottom: 2, left: 2, right: 2 });
  });

  it('counts values that fall outside the grid', () => {
    const result = pasteIntoGrid(values, order, 4, { top: 2, bottom: 2, left: 3, right: 3 },
      [['Eve', 'extra'], ['below', '']]);

    expect(result.values.c[3]).toBe('Eve');
    expect(result.skipped).toBe(2);
    expect(result.range).toEqual({ top: 2, bottom: 2, left: 3, right: 3 });
  });

  it('fills the whole selection with a single value', () => {
    const result = pasteIntoGrid(values, order, 4, { top: 0, bottom: 2, left: 2, right: 2 }, [['X']]);

    expect([result.values.a[2], result.values.b.length, result.values.c[2]]).toEqual(['X', 2, 'X']);
    expect(result.skipped).toBe(0);
  });

  it('clears a range without creating cells', () => {
    const cleared = clearRange(values, order, { top: 0, bottom: 1, left: 1, right: 2 });

    expect(cleared.a).toEqual(['Zapata', '', '']);
    expect(cleared.b).toEqual(['Álvarez', '']);
    expect(cleared.c).toBe(values.c);
  });

  it('keeps accented and plain spellings of a name together', () => {
    const named = buildGridValues(
      ['Angela Ruiz', 'Berta', 'Ángela Díaz', 'Zoe', 'angela Sanz'].map((name, i) => ({
        id: String(i), name, members: [],
      })),
    );

    expect(sortRowOrder(named, ['0', '1', '2', '3', '4'], 0, 'asc')).toEqual(['2', '0', '4', '1', '3']);
  });

  it('sorts ignoring accents and leaves empty cells last in both directions', () => {
    expect(sortRowOrder(values, order, 0, 'asc')).toEqual(['b', 'c', 'a']);
    expect(sortRowOrder(values, order, 2, 'asc')).toEqual(['a', 'c', 'b']);
    expect(sortRowOrder(values, order, 2, 'desc')).toEqual(['c', 'a', 'b']);
  });
});

describe('getNameChanges', () => {
  it('reports nothing when untouched, even for names with stray spaces', () => {
    const padded: GridFamily[] = [{ id: 'p', name: 'Pérez ', members: [] }];
    expect(getNameChanges(padded, buildGridValues(padded)).families).toEqual([]);
  });

  it('returns only the modified names, trimmed', () => {
    const values = buildGridValues(families);
    values.a = ['Zapata', 'Zoe', ' Anna '];
    values.b = ['Álvarez Gil', 'Berta'];

    expect(getNameChanges(families, values)).toEqual({
      families: [
        { id: 'a', members: [{ id: 'a2', name: 'Anna' }] },
        { id: 'b', name: 'Álvarez Gil' },
      ],
      changedCells: 2,
      emptyCells: 0,
    });
  });

  it('flags modified cells left empty', () => {
    const values = buildGridValues(families);
    values.b = ['Álvarez', '  '];

    expect(getNameChanges(families, values).emptyCells).toBe(1);
  });
});

describe('updateGuestNamesHandler', () => {
  const familyId = '550e8400-e29b-41d4-a716-446655440010';
  const memberId = '550e8400-e29b-41d4-a716-446655440030';
  const otherId = '550e8400-e29b-41d4-a716-446655440099';
  const existing = [{ id: familyId, name: 'Smith', magic_token: 'tok', members: [{ id: memberId }] }];

  beforeEach(() => {
    jest.clearAllMocks();
    (prisma.family.findMany as jest.Mock).mockResolvedValue(existing);
    (prisma.wedding.findUnique as jest.Mock).mockResolvedValue({ planner_id: null });
  });

  it('updates the changed names in one transaction', async () => {
    const response = await updateGuestNamesHandler(
      'wedding',
      { families: [{ id: familyId, name: ' Smyth ', members: [{ id: memberId, name: 'Jon' }] }] },
      'actor',
    );

    expect(response.status).toBe(200);
    expect((await response.json()).data).toEqual({ updated_families: 1, updated_members: 1 });
    // Tagged template calls: [sql, ids, names] for families, then for members
    const values = (prisma.$executeRaw as jest.Mock).mock.calls.map(([, ...params]) => params);
    expect(values).toEqual([
      [[familyId], ['Smyth']],
      [[memberId], ['Jon']],
    ]);
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(prisma.trackingEvent.createMany).toHaveBeenCalled();
    expect(revalidateRSVPPage).toHaveBeenCalledWith('tok');
  });

  it('rejects families from another wedding without writing', async () => {
    (prisma.family.findMany as jest.Mock).mockResolvedValue([]);

    const response = await updateGuestNamesHandler('wedding', { families: [{ id: familyId, name: 'X' }] }, 'actor');

    expect(response.status).toBe(403);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('rejects a member that does not belong to the family', async () => {
    const response = await updateGuestNamesHandler(
      'wedding',
      { families: [{ id: familyId, members: [{ id: otherId, name: 'X' }] }] },
      'actor',
    );

    expect(response.status).toBe(404);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('rejects blank names', async () => {
    const response = await updateGuestNamesHandler('wedding', { families: [{ id: familyId, name: '   ' }] }, 'actor');

    expect(response.status).toBe(400);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});
