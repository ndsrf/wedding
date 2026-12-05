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

/**
 * New angle for every guest after the block is rotated by `delta` degrees.
 *
 * @param angles   angles before the drag started (from `currentSeatAngles`)
 * @param blockIds guests moving together; `anchorId` is the one under the pointer
 */
export function arrangeSeats(params: {
  table: TableGeometry;
  angles: Map<string, number>;
  blockIds: string[];
  anchorId: string;
  delta: number;
  mode: ArrangeMode;
  minDistance?: number;
}): Map<string, number> {
  const { table, angles, blockIds, anchorId, delta, mode } = params;
  const minDistance = params.minDistance ?? MIN_SEAT_DISTANCE;
  const result = new Map<string, number>();
  const inBlock = new Set(blockIds);

  // Work in offsets (degrees clockwise) from the block's first seat, so a block crossing 0° or
  // spanning more than half the table is still one continuous arc [0, span].
  const blockAngles = blockIds.map((id) => normalizeAngle((angles.get(id) ?? 0) + delta));
  const sortedBlock = [...blockAngles].sort((a, b) => a - b);
  // The block starts right after the widest gap between its own members.
  let startAngle = sortedBlock[0];
  let widest = -1;
  sortedBlock.forEach((a, k) => {
    const next = k + 1 < sortedBlock.length ? sortedBlock[k + 1] : sortedBlock[0] + 360;
    if (next - a > widest) {
      widest = next - a;
      startAngle = sortedBlock[(k + 1) % sortedBlock.length];
    }
  });
  const origin = startAngle;
  const span = sortedBlock.length > 1 ? 360 - widest : 0;
  blockIds.forEach((id, k) => result.set(id, blockAngles[k]));
  void anchorId; // the block moves rigidly, so which member is under the pointer doesn't matter here

  // Everyone else, split at the middle of the free arc into the clockwise side (offsets after the
  // block's end, growing) and the counter-clockwise side (negative offsets before its start).
  const farMid = (span + 360) / 2;
  const others = [...angles.entries()]
    .filter(([id]) => !inBlock.has(id))
    .map(([id, a]) => {
      const raw = normalizeAngle(a - origin);
      if (raw > span) return { id, off: raw >= farMid ? raw - 360 : raw };
      // Under the block: go to whichever end is closer, those nearest that end first (they get
      // pushed out of the way first); the tiny scale keeps them ahead of guests already outside.
      return raw > span / 2
        ? { id, off: span + (span - raw) * 1e-3 }
        : { id, off: -raw * 1e-3 - 1e-9 };
    });
  const cw = others.filter((o) => o.off >= 0).sort((a, b) => a.off - b.off);
  const ccw = others.filter((o) => o.off < 0).sort((a, b) => b.off - a.off);

  const spread = () => {
    // Keep order going clockwise from the end of the block; space evenly in the free arc.
    const ordered = [...cw, ...[...ccw].reverse()];
    const free = evenlyAlongEdge(table, origin + span, origin + 360, ordered.length);
    ordered.forEach((o, i) => result.set(o.id, normalizeAngle(free[i])));
    return result;
  };

  if (mode === 'spread' || others.length === 0) return spread();

  // Nudge: push each neighbour outwards only as far as needed, in order away from the block.
  // As soon as one guest doesn't have to move, nobody further along does either.
  const STEP = 0.5;
  const push = (side: typeof cw, edge: number, dir: 1 | -1) => {
    let prevOff = edge;
    const placed: number[] = [];
    let settled = false;
    for (const o of side) {
      if (settled) {
        placed.push(o.off);
        continue;
      }
      let off = dir === 1 ? Math.max(o.off, prevOff) : Math.min(o.off, prevOff);
      let guard = 0;
      while (dotDistance(table, origin + prevOff, origin + off) < minDistance && guard++ < 720) {
        off += dir * STEP;
      }
      if (off === o.off) settled = true;
      placed.push(off);
      prevOff = off;
    }
    return placed;
  };
  const cwPlaced = push(cw, span, 1);
  const ccwPlaced = push(ccw, 0, -1);

  // The two sides must not cross or run into each other on the far side of the table.
  const cwLast = cwPlaced.length ? cwPlaced[cwPlaced.length - 1] : span;
  const ccwLast = ccwPlaced.length ? ccwPlaced[ccwPlaced.length - 1] : 0;
  if (cwLast >= ccwLast + 360) return spread();

  cw.forEach((o, i) => result.set(o.id, normalizeAngle(origin + cwPlaced[i])));
  ccw.forEach((o, i) => result.set(o.id, normalizeAngle(origin + ccwPlaced[i])));

  // Final check: no two neighbours too close where one of them moved (overlaps the user already
  // had elsewhere at the table are left alone). Anything else falls back to spreading evenly.
  const ring = [...result.entries()].sort((a, b) => a[1] - b[1]);
  const moved = (id: string) => inBlock.has(id) || Math.abs(wrapSigned((result.get(id) ?? 0) - (angles.get(id) ?? 0))) > 1e-6;
  for (let k = 0; k < ring.length; k++) {
    const [idA, a] = ring[k];
    const [idB, b] = ring[(k + 1) % ring.length];
    if (idA === idB || (!moved(idA) && !moved(idB))) continue;
    if (inBlock.has(idA) && inBlock.has(idB)) continue; // the family's own spacing is the user's choice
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
