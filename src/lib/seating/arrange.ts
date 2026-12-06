/**
 * Seat arrangement around a single table (pure functions, no React).
 *
 * Every guest at a table has an angle (degrees, SVG convention: 0 = right,
 * 90 = down, clockwise). Guests without a custom `seat_angle` use the angle of
 * their automatic seat. When the user drags a guest, a "block" (their whole
 * family, or just them) moves by the same angle, and the other guests make room:
 *
 * - `nudge`: neighbours move just enough to stop dots overlapping; everyone
 *   else stays put, so empty sides of the table stay empty.
 * - `spread`: the other guests keep their order and are spaced evenly along
 *   the rest of the table edge.
 */

import { getGuestPos, resolveSeatAngles, type TableGeometry } from './geometry';

/** Minimum distance between two guest dots (dot radius is 8). */
export const MIN_SEAT_DISTANCE = 24;

export type ArrangeMode = 'nudge' | 'spread';

export interface SeatedGuest {
  id: string;
  family_id?: string | null;
  seating_group?: string | null;
  seat_angle?: number | null;
}

export function normalizeAngle(a: number): number {
  return ((a % 360) + 360) % 360;
}

/** Signed difference in (-180, 180]. */
function wrapSigned(a: number): number {
  const n = normalizeAngle(a);
  return n > 180 ? n - 360 : n;
}

function dotAt(table: TableGeometry, angle: number) {
  const { gx, gy } = getGuestPos(table, { seat_angle: normalizeAngle(angle) }, 0, 1);
  return { x: gx, y: gy };
}

function dotDistance(table: TableGeometry, a: number, b: number): number {
  const p = dotAt(table, a);
  const q = dotAt(table, b);
  return Math.hypot(p.x - q.x, p.y - q.y);
}

/** Angle a guest is currently drawn at: their custom angle, or their automatic seat's angle. */
export function currentSeatAngles(table: TableGeometry, guests: SeatedGuest[]): Map<string, number> {
  const angles = new Map<string, number>();
  const resolved = resolveSeatAngles(table, guests);
  guests.forEach((g, i) => {
    const { gx, gy } = getGuestPos(table, { seat_angle: resolved[i] }, i, guests.length);
    angles.set(g.id, normalizeAngle((Math.atan2(gy, gx) * 180) / Math.PI));
  });
  return angles;
}

function familyKey(g: SeatedGuest): string {
  // A family split into seating groups is treated as separate families.
  return `${g.family_id ?? g.id}::${g.seating_group ?? ''}`;
}

function edgeLength(table: TableGeometry): number {
  let perimeter = 0;
  let prev = dotAt(table, 0);
  for (let a = 2; a <= 360; a += 2) {
    const p = dotAt(table, a);
    perimeter += Math.hypot(p.x - prev.x, p.y - prev.y);
    prev = p;
  }
  return perimeter;
}

/**
 * The grabbed guest plus the members of their family sitting next to them
 * (walking around the table in both directions until someone from another
 * family, or a wide empty gap, appears). Family members already separated
 * from the group don't come along.
 */
export function familyBlock(
  table: TableGeometry,
  guests: SeatedGuest[],
  angles: Map<string, number>,
  grabbedId: string,
): string[] {
  const ring = [...guests].sort((a, b) => (angles.get(a.id) ?? 0) - (angles.get(b.id) ?? 0));
  const start = ring.findIndex((g) => g.id === grabbedId);
  if (start === -1) return [grabbedId];
  const key = familyKey(ring[start]);
  const n = ring.length;
  // A gap much wider than the usual gap between neighbours at this table means "not sitting together".
  const gaps = ring
    .map((g, i) => dotDistance(table, angles.get(g.id) ?? 0, angles.get(ring[(i + 1) % n].id) ?? 0))
    .sort((a, b) => a - b);
  const maxGap = Math.max(MIN_SEAT_DISTANCE * 2.5, gaps[Math.floor((gaps.length - 1) / 2)] * 1.5);
  const block = new Set([grabbedId]);
  for (const dir of [1, -1]) {
    let prev = ring[start];
    for (let step = 1; step < n; step++) {
      const g = ring[(start + dir * step + n * n) % n];
      if (familyKey(g) !== key || block.has(g.id)) break;
      if (dotDistance(table, angles.get(prev.id) ?? 0, angles.get(g.id) ?? 0) > maxGap) break;
      block.add(g.id);
      prev = g;
    }
  }
  return ring.filter((g) => block.has(g.id)).map((g) => g.id);
}

/** Points `count` angles evenly spaced (by distance along the table edge) strictly between `from` and `to` (to > from). */
function evenlyAlongEdge(table: TableGeometry, from: number, to: number, count: number): number[] {
  if (count === 0) return [];
  const steps = Math.max(8, Math.ceil(to - from) * 2);
  const samples: Array<{ angle: number; len: number }> = [{ angle: from, len: 0 }];
  let prev = dotAt(table, from);
  for (let s = 1; s <= steps; s++) {
    const angle = from + ((to - from) * s) / steps;
    const p = dotAt(table, angle);
    samples.push({ angle, len: samples[s - 1].len + Math.hypot(p.x - prev.x, p.y - prev.y) });
    prev = p;
  }
  const total = samples[samples.length - 1].len;
  const result: number[] = [];
  let j = 1;
  for (let k = 1; k <= count; k++) {
    const target = (total * k) / (count + 1);
    while (j < samples.length - 1 && samples[j].len < target) j++;
    const a = samples[j - 1];
    const b = samples[j];
    const f = b.len === a.len ? 0 : (target - a.len) / (b.len - a.len);
    result.push(a.angle + (b.angle - a.angle) * f);
  }
  return result;
}

/** Ids in seat order starting after the widest gap between them, with each one's offset (degrees) from the first. */
function ringOrder(ids: string[], angleOf: (id: string) => number): { ids: string[]; rel: number[] } {
  const sorted = [...ids].sort((a, b) => angleOf(a) - angleOf(b));
  if (sorted.length < 2) return { ids: sorted, rel: sorted.map(() => 0) };
  let startIdx = 0;
  let widest = -1;
  sorted.forEach((id, k) => {
    const a = angleOf(id);
    const next = k + 1 < sorted.length ? angleOf(sorted[k + 1]) : angleOf(sorted[0]) + 360;
    if (next - a > widest) {
      widest = next - a;
      startIdx = (k + 1) % sorted.length;
    }
  });
  const ordered = [...sorted.slice(startIdx), ...sorted.slice(0, startIdx)];
  const first = angleOf(ordered[0]);
  return { ids: ordered, rel: ordered.map((id) => normalizeAngle(angleOf(id) - first)) };
}

/**
 * Splits the guests into families sitting together (contiguous runs, as in `familyBlock`).
 * Used so that, when moving whole families, neighbouring families also move as one piece.
 */
export function familyGroups(table: TableGeometry, guests: SeatedGuest[], angles: Map<string, number>): string[][] {
  const seen = new Set<string>();
  const groups: string[][] = [];
  for (const g of guests) {
    if (seen.has(g.id)) continue;
    const group = familyBlock(table, guests, angles, g.id).filter((id) => !seen.has(id));
    group.forEach((id) => seen.add(id));
    groups.push(group);
  }
  return groups;
}

/**
 * New angle for every guest after the block is rotated by `delta` degrees.
 *
 * The other guests move in units: each entry of `groups` (for example a family sitting together)
 * stays together, keeps its own spacing and goes as a whole to one side of the block, so the block
 * is never dropped between its members. Guests not in any group move on their own.
 *
 * @param angles   angles before the drag started (from `currentSeatAngles`)
 * @param blockIds guests moving together; `anchorId` is the one under the pointer
 * @param groups   units the other guests move in; omit to move everyone individually
 */
export function arrangeSeats(params: {
  table: TableGeometry;
  angles: Map<string, number>;
  blockIds: string[];
  anchorId: string;
  delta: number;
  mode: ArrangeMode;
  minDistance?: number;
  groups?: string[][];
}): Map<string, number> {
  const { table, angles, blockIds, anchorId, delta, mode } = params;
  const minDistance = params.minDistance ?? MIN_SEAT_DISTANCE;
  const result = new Map<string, number>();
  const inBlock = new Set(blockIds);
  void anchorId; // the block moves rigidly, so which member is under the pointer doesn't matter here

  // Work in offsets (degrees clockwise) from the block's first seat, so a block crossing 0° or
  // spanning more than half the table is still one continuous arc [0, span].
  const moved = new Map(blockIds.map((id) => [id, normalizeAngle((angles.get(id) ?? 0) + delta)]));
  const block = ringOrder(blockIds, (id) => moved.get(id) ?? 0);
  const origin = moved.get(block.ids[0]) ?? 0;
  const span = block.rel[block.rel.length - 1] ?? 0;
  moved.forEach((a, id) => result.set(id, a));

  // The other guests as units (families, or single guests).
  const otherIds = [...angles.keys()].filter((id) => !inBlock.has(id));
  const grouped = new Set<string>();
  const unitIds: string[][] = [];
  for (const group of params.groups ?? []) {
    const members = group.filter((id) => angles.has(id) && !inBlock.has(id) && !grouped.has(id));
    members.forEach((id) => grouped.add(id));
    if (members.length) unitIds.push(members);
  }
  otherIds.filter((id) => !grouped.has(id)).forEach((id) => unitIds.push([id]));

  // Each unit goes wholly to the clockwise side (after the block's end) or the counter-clockwise
  // side (before its start), whichever its middle is on. Offsets are from the block's start.
  const farMid = (span + 360) / 2;
  type Unit = { ids: string[]; rel: number[]; extent: number; start: number; key: number };
  const cw: Unit[] = [];
  const ccw: Unit[] = [];
  for (const ids of unitIds) {
    const { ids: ordered, rel } = ringOrder(ids, (id) => angles.get(id) ?? 0);
    const extent = rel[rel.length - 1];
    const firstRaw = normalizeAngle((angles.get(ordered[0]) ?? 0) - origin);
    const mid = normalizeAngle(firstRaw + extent / 2);
    if (mid >= span / 2 && mid < farMid) {
      const start = mid - extent / 2;
      // Units under the block: those nearest its end are pushed out first.
      cw.push({ ids: ordered, rel, extent, start, key: start >= span ? start : span + (span - start) * 1e-3 });
    } else {
      const start = (mid >= farMid ? mid - 360 : mid) - extent / 2;
      const end = start + extent;
      ccw.push({ ids: ordered, rel, extent, start, key: end <= 0 ? end : -end * 1e-3 - 1e-9 });
    }
  }
  cw.sort((a, b) => a.key - b.key); // nearest the block's end first
  ccw.sort((a, b) => b.key - a.key); // nearest the block's start first

  const spread = () => {
    // Keep order going clockwise from the end of the block; space everyone evenly in the free arc.
    const ordered = [...cw, ...[...ccw].reverse()].flatMap((u) => u.ids);
    const free = evenlyAlongEdge(table, origin + span, origin + 360, ordered.length);
    ordered.forEach((id, i) => result.set(id, normalizeAngle(free[i])));
    return result;
  };

  if (mode === 'spread' || unitIds.length === 0) return spread();

  // Nudge: push each unit outwards only as far as needed, in order away from the block.
  // As soon as one unit doesn't have to move, nobody further along does either.
  const STEP = 0.5;
  const dist = (a: number, b: number) => dotDistance(table, origin + a, origin + b);
  const placeCw = () => {
    let prevEnd = span;
    let settled = false;
    return cw.map((u) => {
      if (settled) return u.start;
      let s = Math.max(u.start, prevEnd);
      for (let guard = 0; dist(prevEnd, s) < minDistance && guard < 720; guard++) s += STEP;
      if (s === u.start) settled = true;
      prevEnd = s + u.extent;
      return s;
    });
  };
  const placeCcw = () => {
    let prevStart = 0;
    let settled = false;
    return ccw.map((u) => {
      if (settled) return u.start;
      let e = Math.min(u.start + u.extent, prevStart);
      for (let guard = 0; dist(prevStart, e) < minDistance && guard < 720; guard++) e -= STEP;
      if (e === u.start + u.extent) settled = true;
      prevStart = e - u.extent;
      return e - u.extent;
    });
  };
  const cwStarts = placeCw();
  const ccwStarts = placeCcw();

  // The two sides must not cross on the far side of the table.
  const cwEnd = cw.length ? cwStarts[cw.length - 1] + cw[cw.length - 1].extent : span;
  const ccwStart = ccw.length ? ccwStarts[ccw.length - 1] : 0;
  if (cwEnd >= ccwStart + 360) return spread();

  const unitOf = new Map<string, number>();
  [...cw, ...ccw].forEach((u, k) => u.ids.forEach((id) => unitOf.set(id, k)));
  blockIds.forEach((id) => unitOf.set(id, -1));
  cw.forEach((u, k) => u.ids.forEach((id, j) => result.set(id, normalizeAngle(origin + cwStarts[k] + u.rel[j]))));
  ccw.forEach((u, k) => u.ids.forEach((id, j) => result.set(id, normalizeAngle(origin + ccwStarts[k] + u.rel[j]))));

  // Final check: no two neighbours from different units too close where one of them moved
  // (overlaps the user already had elsewhere at the table are left alone, and a unit's own
  // spacing is the user's choice). Anything else falls back to spreading evenly.
  const ring = [...result.entries()].sort((a, b) => a[1] - b[1]);
  const hasMoved = (id: string) =>
    inBlock.has(id) || Math.abs(wrapSigned((result.get(id) ?? 0) - (angles.get(id) ?? 0))) > 1e-6;
  for (let k = 0; k < ring.length; k++) {
    const [idA, a] = ring[k];
    const [idB, b] = ring[(k + 1) % ring.length];
    if (idA === idB || unitOf.get(idA) === unitOf.get(idB)) continue;
    if (!hasMoved(idA) && !hasMoved(idB)) continue;
    if (dotDistance(table, a, b) < minDistance - 0.01) return spread();
  }
  return result;
}

/**
 * Spacing to keep between dots at this table: the usual minimum, reduced on a
 * crowded table so the guests can still all fit around it.
 */
export function seatSpacing(table: TableGeometry, guestCount: number): number {
  if (guestCount < 2) return MIN_SEAT_DISTANCE;
  const perimeter = edgeLength(table);
  return Math.min(MIN_SEAT_DISTANCE, (perimeter / guestCount) * 0.9);
}

/** Guest ids ordered clockwise from 12 o'clock — used as seat_index so lists/PDF follow the drawing. */
export function clockwiseOrder(angles: Map<string, number>): string[] {
  return [...angles.entries()]
    .sort((a, b) => normalizeAngle(a[1] + 90) - normalizeAngle(b[1] + 90))
    .map(([id]) => id);
}
