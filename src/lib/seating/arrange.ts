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

/**
 * Positions along the table edge. Arrangement works in "edge length" rather than angles, so a family
 * keeps the same distance between its members when it is pushed round a corner of a rectangle.
 */
interface EdgeMap {
  perimeter: number;
  arcOf(angle: number): number;
  angleOf(arc: number): number;
}

const EDGE_STEP = 0.5; // degrees between samples
const edgeCache = new Map<string, EdgeMap>();

function edgeMap(table: TableGeometry): EdgeMap {
  const key = `${table.type}:${table.width}:${table.height}`;
  const cached = edgeCache.get(key);
  if (cached) return cached;
  const n = Math.round(360 / EDGE_STEP);
  const cum = [0];
  let prev = dotAt(table, 0);
  for (let i = 1; i <= n; i++) {
    const p = dotAt(table, i * EDGE_STEP);
    cum.push(cum[i - 1] + Math.hypot(p.x - prev.x, p.y - prev.y));
    prev = p;
  }
  const perimeter = cum[n];
  const map: EdgeMap = {
    perimeter,
    arcOf(angle) {
      const t = normalizeAngle(angle) / EDGE_STEP;
      const i = Math.min(n - 1, Math.floor(t));
      return cum[i] + (cum[i + 1] - cum[i]) * (t - i);
    },
    angleOf(arc) {
      const s = ((arc % perimeter) + perimeter) % perimeter;
      let lo = 0;
      let hi = n;
      while (hi - lo > 1) {
        const mid = (lo + hi) >> 1;
        if (cum[mid] <= s) lo = mid;
        else hi = mid;
      }
      const f = cum[hi] === cum[lo] ? 0 : (s - cum[lo]) / (cum[hi] - cum[lo]);
      return normalizeAngle((lo + f) * EDGE_STEP);
    },
  };
  if (edgeCache.size > 50) edgeCache.clear();
  edgeCache.set(key, map);
  return map;
}

/**
 * A set of guests in seat order, with each one's distance along the edge from the first.
 * The first is the member whose neighbour (counter-clockwise, among everyone at the table) is
 * not in the set — so a couple facing each other across a long table, with nobody in the wide
 * empty stretch between them, is ordered by where the other guests actually are.
 */
function ringOrder(
  ids: string[],
  ring: string[],
  arcOf: (id: string) => number,
  perimeter: number,
): { ids: string[]; rel: number[] } {
  if (ids.length < 2) return { ids: [...ids], rel: ids.map(() => 0) };
  const members = new Set(ids);
  const pos = new Map(ring.map((id, k) => [id, k]));
  const prevOf = (id: string) => ring[((pos.get(id) ?? 0) - 1 + ring.length) % ring.length];
  const gapBefore = (id: string) => (((arcOf(id) - arcOf(prevOf(id))) % perimeter) + perimeter) % perimeter;
  let candidates = ids.filter((id) => !members.has(prevOf(id)));
  if (candidates.length === 0) {
    // Nobody else at the table: start after the widest gap between the members themselves.
    candidates = [...ids];
  }
  const first = candidates.reduce((best, id) => (gapBefore(id) > gapBefore(best) ? id : best));
  const rel = (id: string) => (((arcOf(id) - arcOf(first)) % perimeter) + perimeter) % perimeter;
  const ordered = [...ids].sort((a, b) => rel(a) - rel(b));
  return { ids: ordered, rel: ordered.map(rel) };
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
  const edge = edgeMap(table);
  const P = edge.perimeter;
  const arcOf = (id: string) => edge.arcOf(angles.get(id) ?? 0);
  const ring = [...angles.keys()].sort((x, y) => normalizeAngle(angles.get(x) ?? 0) - normalizeAngle(angles.get(y) ?? 0));

  // Everything below is in distance along the edge, measured clockwise from the block's first seat
  // after the drop, so the block is the stretch [0, span] even when it crosses 0° or most of the table.
  // The block keeps its own spacing along the edge; the guest under the pointer follows the drag angle.
  const block = ringOrder(blockIds, ring, arcOf, P);
  const anchorIdx = Math.max(0, block.ids.indexOf(anchorId));
  const anchorAngle = angles.get(block.ids[anchorIdx]) ?? 0;
  const origin = edge.arcOf(anchorAngle + delta) - block.rel[anchorIdx];
  const span = block.rel[block.rel.length - 1] ?? 0;
  const angleAt = (offset: number) => edge.angleOf(origin + offset);
  block.ids.forEach((id, j) => result.set(id, angleAt(block.rel[j])));

  // The other guests as units (families, or single guests).
  const otherIds = ring.filter((id) => !inBlock.has(id));
  const grouped = new Set<string>();
  const unitIds: string[][] = [];
  for (const group of params.groups ?? []) {
    const members = group.filter((id) => angles.has(id) && !inBlock.has(id) && !grouped.has(id));
    members.forEach((id) => grouped.add(id));
    if (members.length) unitIds.push(members);
  }
  otherIds.filter((id) => !grouped.has(id)).forEach((id) => unitIds.push([id]));

  // Each unit goes wholly to the clockwise side (after the block's end) or the counter-clockwise
  // side (before its start), whichever its middle is on.
  const farMid = (span + P) / 2;
  type Unit = { ids: string[]; rel: number[]; extent: number; start: number; under: boolean };
  const cw: Unit[] = [];
  const ccw: Unit[] = [];
  const unitRing = ring.filter((id) => !inBlock.has(id));
  for (const ids of unitIds) {
    const { ids: ordered, rel } = ringOrder(ids, unitRing, arcOf, P);
    const extent = rel[rel.length - 1];
    const firstRaw = (((arcOf(ordered[0]) - origin) % P) + P) % P;
    const mid = (firstRaw + extent / 2) % P;
    if (mid >= span / 2 && mid < farMid) {
      const start = mid - extent / 2;
      cw.push({ ids: ordered, rel, extent, start, under: start < span });
    } else {
      const start = (mid >= farMid ? mid - P : mid) - extent / 2;
      ccw.push({ ids: ordered, rel, extent, start, under: start + extent > 0 });
    }
  }
  // Pushed out in order away from the block: first the units under it (nearest its edge first),
  // then the ones beyond it (nearest first).
  cw.sort((x, y) => (x.under !== y.under ? (x.under ? -1 : 1) : x.under ? y.start - x.start : x.start - y.start));
  ccw.sort((x, y) => {
    const ex = x.start + x.extent;
    const ey = y.start + y.extent;
    return x.under !== y.under ? (x.under ? -1 : 1) : x.under ? ex - ey : ey - ex;
  });

  const spread = () => {
    // Keep order going clockwise from the end of the block; space everyone evenly in the free stretch.
    const ordered = [...cw, ...[...ccw].reverse()].flatMap((u) => u.ids);
    ordered.forEach((id, i) => result.set(id, angleAt(span + ((P - span) * (i + 1)) / (ordered.length + 1))));
    return result;
  };

  if (mode === 'spread' || unitIds.length === 0) return spread();

  // Nudge: push each unit outwards only as far as needed, in order away from the block.
  // As soon as one unit doesn't have to move, nobody further along does either.
  const STEP = 0.5;
  const GUARD = Math.ceil((2 * P) / STEP);
  const dist = (x: number, y: number) => dotDistance(table, angleAt(x), angleAt(y));
  const placeCw = () => {
    let prevEnd = span;
    let settled = false;
    return cw.map((u) => {
      if (settled) return u.start;
      let s = Math.max(u.start, prevEnd);
      for (let guard = 0; dist(prevEnd, s) < minDistance && guard < GUARD; guard++) s += STEP;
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
      for (let guard = 0; dist(prevStart, e) < minDistance && guard < GUARD; guard++) e -= STEP;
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
  if (cwEnd >= ccwStart + P) return spread();

  const unitOf = new Map<string, number>();
  [...cw, ...ccw].forEach((u, k) => u.ids.forEach((id) => unitOf.set(id, k)));
  blockIds.forEach((id) => unitOf.set(id, -1));
  const place = (u: Unit, start: number) =>
    u.ids.forEach((id, j) => result.set(id, start === u.start ? normalizeAngle(angles.get(id) ?? 0) : angleAt(start + u.rel[j])));
  cw.forEach((u, k) => place(u, cwStarts[k]));
  ccw.forEach((u, k) => place(u, ccwStarts[k]));

  // Final check: no two neighbours from different units too close where one of them moved
  // (overlaps the user already had elsewhere at the table are left alone), and no family squeezed
  // together going round a corner. Anything else falls back to spreading evenly.
  const after = [...result.entries()].sort((x, y) => x[1] - y[1]);
  const hasMoved = (id: string) =>
    inBlock.has(id) || Math.abs(wrapSigned((result.get(id) ?? 0) - (angles.get(id) ?? 0))) > 1e-6;
  for (let k = 0; k < after.length; k++) {
    const [idA, a] = after[k];
    const [idB, b] = after[(k + 1) % after.length];
    if (idA === idB || (!hasMoved(idA) && !hasMoved(idB))) continue;
    const d = dotDistance(table, a, b);
    if (unitOf.get(idA) !== unitOf.get(idB)) {
      if (d < minDistance - 0.01) return spread();
    } else if (unitOf.get(idA) !== -1) {
      const before = dotDistance(table, angles.get(idA) ?? 0, angles.get(idB) ?? 0);
      if (d < Math.min(before, minDistance) * 0.7) return spread();
    }
  }
  return result;
}

/**
 * Spacing to keep between dots at this table: the usual minimum, reduced on a
 * crowded table so the guests can still all fit around it.
 */
export function seatSpacing(table: TableGeometry, guestCount: number): number {
  if (guestCount < 2) return MIN_SEAT_DISTANCE;
  const perimeter = edgeMap(table).perimeter;
  return Math.min(MIN_SEAT_DISTANCE, (perimeter / guestCount) * 0.9);
}

/** Guest ids ordered clockwise from 12 o'clock — used as seat_index so lists/PDF follow the drawing. */
export function clockwiseOrder(angles: Map<string, number>): string[] {
  return [...angles.entries()]
    .sort((a, b) => normalizeAngle(a[1] + 90) - normalizeAngle(b[1] + 90))
    .map(([id]) => id);
}
