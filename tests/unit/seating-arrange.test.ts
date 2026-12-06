import {
  arrangeSeats,
  clockwiseOrder,
  currentSeatAngles,
  familyBlock,
  familyGroups,
  normalizeAngle,
  seatSpacing,
  MIN_SEAT_DISTANCE,
  type SeatedGuest,
} from '@/lib/seating/arrange';
import { getGuestPos } from '@/lib/seating/geometry';

const round = { type: 'circle', width: 120, height: 120 };
const rect = { type: 'rectangle', width: 200, height: 60 };

function dot(table: typeof round, angle: number) {
  const { gx, gy } = getGuestPos(table, { seat_angle: normalizeAngle(angle) }, 0, 1);
  return { x: gx, y: gy };
}

function minPairDistance(table: typeof round, angles: Map<string, number>) {
  const list = [...angles.values()];
  let min = Infinity;
  for (let i = 0; i < list.length; i++)
    for (let j = i + 1; j < list.length; j++) {
      const p = dot(table, list[i]);
      const q = dot(table, list[j]);
      min = Math.min(min, Math.hypot(p.x - q.x, p.y - q.y));
    }
  return min;
}

const angleMap = (entries: Record<string, number>) => new Map(Object.entries(entries));

describe('currentSeatAngles', () => {
  it('uses the automatic seats when nobody has a custom angle', () => {
    const guests: SeatedGuest[] = [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }];
    const angles = currentSeatAngles(round, guests);
    expect(angles.get('a')).toBeCloseTo(270); // first automatic seat is at 12 o'clock
    expect(angles.get('b')).toBeCloseTo(0);
    expect(angles.get('c')).toBeCloseTo(90);
  });

  it('puts a guest without an angle in the widest gap once the table is arranged', () => {
    // three guests squeezed on the right; the newcomer goes opposite them
    const guests: SeatedGuest[] = [{ id: 'a', seat_angle: 330 }, { id: 'b', seat_angle: 0 }, { id: 'c', seat_angle: 30 }, { id: 'new' }];
    const angles = currentSeatAngles(round, guests);
    expect(angles.get('new')).toBeCloseTo(180, 0);
    expect(angles.get('b')).toBeCloseTo(0);
  });

  it('gives several newcomers separate gaps', () => {
    const guests: SeatedGuest[] = [{ id: 'a', seat_angle: 0 }, { id: 'n1' }, { id: 'n2' }];
    const angles = currentSeatAngles(round, guests);
    expect(minPairDistance(round, angles)).toBeGreaterThan(MIN_SEAT_DISTANCE);
  });

  it.each([
    ['round', round],
    ['rectangle', rect],
    ['small rectangle', { type: 'rectangle', width: 120, height: 60 }],
    ['square', { type: 'square', width: 80, height: 80 }],
  ])('matches where the guest is drawn on a %s table, so the first drag does not move anyone', (_name, table) => {
    for (const count of [1, 2, 5, 8, 11]) {
      const guests: SeatedGuest[] = Array.from({ length: count }, (_, i) => ({ id: `g${i}` }));
      const angles = currentSeatAngles(table, guests);
      guests.forEach((g, i) => {
        const auto = getGuestPos(table, g, i, guests.length);
        const custom = getGuestPos(table, { seat_angle: angles.get(g.id) }, i, guests.length);
        expect(custom.gx).toBeCloseTo(auto.gx);
        expect(custom.gy).toBeCloseTo(auto.gy);
        expect(custom.tx).toBeCloseTo(auto.tx);
        expect(custom.ty).toBeCloseTo(auto.ty);
        expect(custom.textAnchor).toBe(auto.textAnchor);
      });
    }
  });
});

describe('familyBlock', () => {
  const guests: SeatedGuest[] = [
    { id: 'ana', family_id: 'f1' },
    { id: 'luis', family_id: 'f1' },
    { id: 'eva', family_id: 'f2' },
    { id: 'kid', family_id: 'f1' },
  ];

  it('moves the couple together', () => {
    const angles = angleMap({ ana: 0, luis: 20, eva: 90, kid: 180 });
    expect(familyBlock(round, guests, angles, 'ana')).toEqual(['ana', 'luis']);
    expect(familyBlock(round, guests, angles, 'luis')).toEqual(['ana', 'luis']);
  });

  it('leaves a family member who already sits apart', () => {
    const angles = angleMap({ ana: 0, luis: 20, eva: 90, kid: 180 });
    expect(familyBlock(round, guests, angles, 'kid')).toEqual(['kid']);
  });

  it('follows the family across the 0/360 boundary', () => {
    const angles = angleMap({ ana: 350, luis: 10, eva: 90, kid: 200 });
    expect(familyBlock(round, guests, angles, 'luis').sort()).toEqual(['ana', 'luis']);
  });

  it('treats seating groups of a split family separately', () => {
    const split: SeatedGuest[] = [
      { id: 'a', family_id: 'f', seating_group: 'kids' },
      { id: 'b', family_id: 'f', seating_group: 'adults' },
    ];
    expect(familyBlock(round, split, angleMap({ a: 0, b: 20 }), 'a')).toEqual(['a']);
  });

  it('moves the synthetic couple seats together', () => {
    const couple: SeatedGuest[] = [
      { id: 'couple-member-1', family_id: 'couple-family' },
      { id: 'couple-member-2', family_id: 'couple-family' },
      { id: 'x', family_id: 'f' },
    ];
    expect(familyBlock(round, couple, angleMap({ 'couple-member-1': 270, 'couple-member-2': 300, x: 90 }), 'couple-member-2'))
      .toEqual(['couple-member-1', 'couple-member-2']);
  });
});

describe('arrangeSeats – nudge', () => {
  it('moves the block by the drag angle and leaves far-away guests alone', () => {
    const angles = angleMap({ a: 0, b: 20, c: 180, d: 200 });
    const out = arrangeSeats({ table: round, angles, blockIds: ['a', 'b'], anchorId: 'a', delta: 60, mode: 'nudge' });
    expect(out.get('a')).toBeCloseTo(60);
    expect(out.get('b')).toBeCloseTo(80);
    expect(out.get('c')).toBeCloseTo(180);
    expect(out.get('d')).toBeCloseTo(200);
  });

  it('pushes guests out of the way instead of overlapping them', () => {
    const angles = angleMap({ a: 0, b: 90, c: 110, d: 250 });
    const out = arrangeSeats({ table: round, angles, blockIds: ['a'], anchorId: 'a', delta: 92, mode: 'nudge' });
    expect(out.get('a')).toBeCloseTo(92);
    expect(minPairDistance(round, out)).toBeGreaterThanOrEqual(MIN_SEAT_DISTANCE - 0.5);
    expect(out.get('d')).toBeCloseTo(250); // untouched
  });

  it('keeps an empty side of the table empty', () => {
    // everybody on the top half; drag one guest a little along the top
    const angles = angleMap({ a: 200, b: 230, c: 260, d: 290, e: 320 });
    const out = arrangeSeats({ table: round, angles, blockIds: ['c'], anchorId: 'c', delta: 5, mode: 'nudge' });
    for (const a of out.values()) expect(a).toBeGreaterThan(180);
  });

  it('works on rectangular tables', () => {
    const angles = angleMap({ a: 0, b: 270, c: 280, d: 90 });
    const out = arrangeSeats({ table: rect, angles, blockIds: ['a'], anchorId: 'a', delta: 275, mode: 'nudge' });
    expect(minPairDistance(rect, out)).toBeGreaterThanOrEqual(MIN_SEAT_DISTANCE - 0.5);
  });
});

describe('arrangeSeats – review regressions', () => {
  const tenAround = (table: typeof round, familyOf: (i: number) => string) => {
    const guests: SeatedGuest[] = Array.from({ length: 10 }, (_, i) => ({ id: `g${i}`, family_id: familyOf(i) }));
    return { guests, angles: currentSeatAngles(table, guests) };
  };

  it.each(['nudge', 'spread'] as const)('keeps others out of a family spanning more than half the table (%s)', (mode) => {
    const { guests, angles } = tenAround(round, (i) => (i < 7 ? 'big' : `solo${i}`));
    const block = familyBlock(round, guests, angles, 'g0');
    expect(block).toHaveLength(7);
    const out = arrangeSeats({ table: round, angles, blockIds: block, anchorId: 'g0', delta: 5, mode, minDistance: seatSpacing(round, 10) });
    expect(minPairDistance(round, out)).toBeGreaterThanOrEqual(seatSpacing(round, 10) - 0.5);
    for (const id of ['g7', 'g8', 'g9']) {
      // still outside the family's arc (family now covers 275°..131° going clockwise)
      const a = out.get(id)!;
      expect(a > 131 && a < 275).toBe(true);
    }
  });

  it('does not let one side pushed all the way round land on the other side', () => {
    const small = { type: 'circle', width: 80, height: 80 };
    const { guests, angles } = tenAround(small, (i) => `f${Math.floor(i / 3)}`);
    const block = familyBlock(small, guests, angles, 'g8');
    for (const delta of [-60, -90, -104, -150, 104, 170]) {
      const out = arrangeSeats({ table: small, angles, blockIds: block, anchorId: 'g8', delta, mode: 'nudge', minDistance: seatSpacing(small, 10) });
      expect(minPairDistance(small, out)).toBeGreaterThanOrEqual(seatSpacing(small, 10) - 0.5);
    }
  });

  it('never brings two guests closer than the spacing (random drags)', () => {
    const tables = [round, rect, { type: 'square', width: 80, height: 80 }, { type: 'circle', width: 80, height: 80 }];
    let seed = 42;
    const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    for (let trial = 0; trial < 400; trial++) {
      const table = tables[trial % tables.length];
      const n = 1 + Math.floor(rand() * 12);
      const guests: SeatedGuest[] = Array.from({ length: n }, (_, i) => ({ id: `g${i}`, family_id: `f${Math.floor(i / (1 + (trial % 3)))}` }));
      const angles = currentSeatAngles(table, guests);
      const spacing = seatSpacing(table, n);
      const grab = `g${Math.floor(rand() * n)}`;
      const blockIds = rand() < 0.3 ? [grab] : familyBlock(table, guests, angles, grab);
      const delta = rand() * 360 - 180;
      for (const mode of ['nudge', 'spread'] as const) {
        const out = arrangeSeats({ table, angles, blockIds, anchorId: grab, delta, mode, minDistance: spacing });
        const ids = [...out.keys()];
        for (let i = 0; i < ids.length; i++) {
          for (let j = i + 1; j < ids.length; j++) {
            if (blockIds.includes(ids[i]) && blockIds.includes(ids[j])) continue;
            const before = Math.hypot(dot(table, angles.get(ids[i])!).x - dot(table, angles.get(ids[j])!).x, dot(table, angles.get(ids[i])!).y - dot(table, angles.get(ids[j])!).y);
            const p = dot(table, out.get(ids[i])!);
            const q = dot(table, out.get(ids[j])!);
            const after = Math.hypot(p.x - q.x, p.y - q.y);
            // pairs the move brought closer must end up at least the spacing apart
            if (after < before - 0.01) expect(after).toBeGreaterThanOrEqual(spacing - 0.5);
          }
        }
      }
    }
  });
});

/** True when the group's members sit next to each other round the table (nobody else in between). */
function contiguous(out: Map<string, number>, group: string[]) {
  const ring = [...out.entries()].sort((a, b) => a[1] - b[1]).map(([id]) => id);
  const n = ring.length;
  const inGroup = ring.map((id) => group.includes(id));
  // count the places where the ring goes from "not in group" to "in group"; contiguous means at most one
  let starts = 0;
  for (let i = 0; i < n; i++) if (inGroup[i] && !inGroup[(i - 1 + n) % n]) starts++;
  return starts <= 1;
}

describe('arrangeSeats – families stay together when moving families', () => {
  // Familia Blanco sits at 90° and 120°; Ana sits alone at 270°; two other single guests elsewhere.
  const guests: SeatedGuest[] = [
    { id: 'blanco1', family_id: 'blanco' },
    { id: 'blanco2', family_id: 'blanco' },
    { id: 'ana', family_id: 'ana' },
    { id: 'x', family_id: 'x' },
    { id: 'y', family_id: 'y' },
  ];
  const angles = angleMap({ blanco1: 90, blanco2: 120, ana: 270, x: 0, y: 200 });
  const spacing = seatSpacing(round, guests.length);
  const groups = familyGroups(round, guests, angles);

  it('finds the families sitting together', () => {
    expect(groups).toContainEqual(['blanco1', 'blanco2']);
  });

  it.each(['nudge', 'spread'] as const)('moves a family that is dropped on as one piece (%s)', (mode) => {
    // drop Ana at 105°, right between the two Blancos
    const out = arrangeSeats({ table: round, angles, blockIds: ['ana'], anchorId: 'ana', delta: -165, mode, minDistance: spacing, groups });
    expect(out.get('ana')).toBeCloseTo(105);
    expect(contiguous(out, ['blanco1', 'blanco2'])).toBe(true);
    expect(minPairDistance(round, out)).toBeGreaterThanOrEqual(spacing - 0.5);
  });

  it('keeps the family\'s own spacing when it is pushed aside', () => {
    const out = arrangeSeats({ table: round, angles, blockIds: ['ana'], anchorId: 'ana', delta: -165, mode: 'nudge', minDistance: spacing, groups });
    const gap = normalizeAngle(out.get('blanco2')! - out.get('blanco1')!);
    expect(gap).toBeCloseTo(30);
  });

  it('does the same when a whole family is dropped between another family', () => {
    const withCouple: SeatedGuest[] = [
      ...guests.filter((g) => g.id !== 'ana'),
      { id: 'c1', family_id: 'couple' },
      { id: 'c2', family_id: 'couple' },
    ];
    const a = angleMap({ blanco1: 90, blanco2: 130, x: 0, y: 200, c1: 260, c2: 280 });
    const g = familyGroups(round, withCouple, a);
    const out = arrangeSeats({ table: round, angles: a, blockIds: ['c1', 'c2'], anchorId: 'c1', delta: -160, mode: 'nudge', minDistance: spacing, groups: g });
    expect(contiguous(out, ['blanco1', 'blanco2'])).toBe(true);
    expect(contiguous(out, ['c1', 'c2'])).toBe(true);
  });

  it('can still split a family when moving one person at a time', () => {
    const out = arrangeSeats({ table: round, angles, blockIds: ['ana'], anchorId: 'ana', delta: -165, mode: 'nudge', minDistance: spacing });
    expect(contiguous(out, ['blanco1', 'blanco2'])).toBe(false);
  });

  it('never splits a family in family mode (random seats and drags)', () => {
    const tables = [round, rect, { type: 'rectangle', width: 300, height: 60 }, { type: 'square', width: 80, height: 80 }];
    let seed = 7;
    const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    for (let trial = 0; trial < 600; trial++) {
      const table = tables[trial % tables.length];
      const n = 3 + Math.floor(rand() * 10);
      // guests at random places, families as runs of 1–4 people next to each other
      const raw = Array.from({ length: n }, () => rand() * 360).sort((x, y) => x - y);
      const turn = rand() * 360;
      const gs: SeatedGuest[] = [];
      for (let i = 0, f = 0, left = 0; i < n; i++) {
        if (left === 0) { f++; left = 1 + Math.floor(rand() * 4); }
        left--;
        gs.push({ id: `g${i}`, family_id: `f${f}` });
      }
      const a = new Map(gs.map((g, i) => [g.id, normalizeAngle(raw[i] + turn)]));
      const grab = `g${Math.floor(rand() * n)}`;
      const blockIds = familyBlock(table, gs, a, grab);
      const g = familyGroups(table, gs, a);
      const sp = seatSpacing(table, n);
      const delta = rand() * 360 - 180;
      for (const mode of ['nudge', 'spread'] as const) {
        const out = arrangeSeats({ table, angles: a, blockIds, anchorId: grab, delta, mode, minDistance: sp, groups: g });
        for (const group of g) expect(contiguous(out, group.filter((id) => !blockIds.includes(id)))).toBe(true);
        expect(contiguous(out, blockIds)).toBe(true);
        expect(out.size).toBe(n);
      }
    }
  });

  // A couple facing each other across a long table, with a family and a single guest at the left end.
  const longTable = { type: 'rectangle', width: 220, height: 80 };
  const across: SeatedGuest[] = [
    { id: 'a1', family_id: 'a' },
    { id: 'a2', family_id: 'a' },
    { id: 'b', family_id: 'b' },
    { id: 'c', family_id: 'b' },
    { id: 'd', family_id: 'd' },
  ];

  it('does not split a couple sitting across a long table', () => {
    const a = angleMap({ a1: 260, a2: 100, b: 160, c: 170, d: 215 });
    const g = familyGroups(longTable, across, a);
    expect(g).toContainEqual(expect.arrayContaining(['a1', 'a2']));
    const out = arrangeSeats({ table: longTable, angles: a, blockIds: ['b', 'c'], anchorId: 'b', delta: 180, mode: 'nudge', minDistance: seatSpacing(longTable, 5), groups: g });
    expect(contiguous(out, ['a1', 'a2'])).toBe(true);
  });

  it('leaves the other end of the table alone when that couple moves a little', () => {
    const a = angleMap({ a1: 260, a2: 100, b: 150, c: 170, d: 215 });
    const g = familyGroups(longTable, across, a);
    const blockIds = familyBlock(longTable, across, a, 'a1');
    for (const mode of ['nudge', 'spread'] as const) {
      const out = arrangeSeats({ table: longTable, angles: a, blockIds, anchorId: 'a1', delta: 5, mode, minDistance: seatSpacing(longTable, 5), groups: g });
      for (const id of ['b', 'c', 'd']) expect(Math.abs(out.get(id)! - a.get(id)!)).toBeLessThan(15);
    }
  });

  it('keeps a family\'s spacing along the edge when it is pushed round a corner', () => {
    const narrow = { type: 'rectangle', width: 300, height: 60 };
    const gs: SeatedGuest[] = [
      { id: 'f1', family_id: 'f' }, { id: 'f2', family_id: 'f' }, { id: 'f3', family_id: 'f' },
      { id: 'me', family_id: 'me' },
    ];
    const dist = (out: Map<string, number>, x: string, y: string) => {
      const p = dot(narrow, out.get(x)!);
      const q = dot(narrow, out.get(y)!);
      return Math.hypot(p.x - q.x, p.y - q.y);
    };
    let seed = 99;
    const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    for (let trial = 0; trial < 300; trial++) {
      const base = rand() * 360;
      const a = angleMap({ f1: base, f2: base + 8 + rand() * 10, f3: base + 20 + rand() * 10, me: base + 60 + rand() * 200 });
      const g = familyGroups(narrow, gs, a);
      const out = arrangeSeats({ table: narrow, angles: a, blockIds: ['me'], anchorId: 'me', delta: rand() * 120 - 60, mode: 'nudge', minDistance: seatSpacing(narrow, 4), groups: g });
      for (const [x, y] of [['f1', 'f2'], ['f2', 'f3']]) {
        if (dist(a, x, y) >= MIN_SEAT_DISTANCE) expect(dist(out, x, y)).toBeGreaterThanOrEqual(16); // dots never touch
      }
    }
  });

  it('keeps the guest under the pointer following the drag on a rectangle', () => {
    const a = angleMap({ x1: 250, x2: 265, y: 90 });
    const out = arrangeSeats({ table: longTable, angles: a, blockIds: ['x1', 'x2'], anchorId: 'x2', delta: -40, mode: 'nudge' });
    expect(out.get('x2')).toBeCloseTo(225, 1);
  });
});

describe('arrangeSeats – spread', () => {
  it('keeps the block where it was dropped and spaces the rest evenly in order', () => {
    const angles = angleMap({ a: 0, b: 20, c: 100, d: 200, e: 300 });
    const out = arrangeSeats({ table: round, angles, blockIds: ['a', 'b'], anchorId: 'a', delta: 0, mode: 'spread' });
    expect(out.get('a')).toBeCloseTo(0);
    expect(out.get('b')).toBeCloseTo(20);
    // free arc 20 -> 360, three guests: 105, 190, 275
    expect(out.get('c')).toBeCloseTo(105, 0);
    expect(out.get('d')).toBeCloseTo(190, 0);
    expect(out.get('e')).toBeCloseTo(275, 0);
  });
});

describe('seatSpacing', () => {
  it('shrinks on a crowded table so everyone still fits', () => {
    expect(seatSpacing(round, 4)).toBe(MIN_SEAT_DISTANCE);
    expect(seatSpacing({ type: 'circle', width: 80, height: 80 }, 20)).toBeLessThan(MIN_SEAT_DISTANCE);
  });
});

describe('clockwiseOrder', () => {
  it('orders guests clockwise from 12 o\'clock', () => {
    expect(clockwiseOrder(angleMap({ right: 0, top: 270, bottom: 90, left: 180 }))).toEqual([
      'top',
      'right',
      'bottom',
      'left',
    ]);
  });
});
