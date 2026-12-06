/**
 * Shared Seating Geometry Helpers
 *
 * Pure coordinate/geometry utilities used by both the interactive SeatingLayout
 * SVG canvas and the server-side Seating Plan PDF renderer so that table shapes,
 * rotations, and guest seat positions match 1:1.
 */

export const BASE_VIEW = { x: 0, y: 0, w: 1200, h: 800 } as const;
export const GUEST_DOT_GAP = 12;
export const GUEST_LABEL_GAP = 15;

export interface TableGeometry {
  type?: string | null;
  width?: number | null;
  height?: number | null;
  x?: number | null;
  y?: number | null;
  rotation?: number | null;
}

export interface GuestSeatInput {
  seat_angle?: number | null;
}

export interface GuestPos {
  gx: number;
  gy: number;
  tx: number;
  ty: number;
  textAnchor: 'start' | 'middle' | 'end';
}

export function getTableDimensions(table: TableGeometry): {
  type: 'circle' | 'rectangle' | 'square';
  width: number;
  height: number;
} {
  const rawType = table.type || 'circle';
  const type: 'circle' | 'rectangle' | 'square' =
    rawType === 'rectangle' ? 'rectangle' : rawType === 'square' ? 'square' : 'circle';
  const width = table.width || (type === 'rectangle' ? 120 : 80);
  const height = table.height || (type === 'rectangle' ? 60 : 80);
  return { type, width, height };
}

/**
 * Point `gap` units outside a table's edge (circle/rectangle/square) along the ray at `angleDeg`.
 * For rectangles the ray meets the table's box grown by `gap` on every side, so the automatic
 * seats (which sit exactly `gap` outside a side) map to an angle and back to the same point.
 */
export function getPerimeterPoint(table: TableGeometry, angleDeg: number, gap: number) {
  const theta = (angleDeg * Math.PI) / 180;
  const dx = Math.cos(theta);
  const dy = Math.sin(theta);
  const { type, width, height } = getTableDimensions(table);

  if (type === 'circle') {
    const r = width / 2;
    return { x: dx * (r + gap), y: dy * (r + gap), dx, dy };
  }

  // Rectangle/square: scale the ray until it hits the grown box.
  const hw = width / 2 + gap;
  const hh = height / 2 + gap;
  const tx = Math.abs(dx) < 1e-9 ? Infinity : hw / Math.abs(dx);
  const ty = Math.abs(dy) < 1e-9 ? Infinity : hh / Math.abs(dy);
  const t = Math.min(tx, ty);
  return { x: dx * t, y: dy * t, dx, dy };
}

type Side = 'top' | 'right' | 'bottom' | 'left';

/** Which side of a rectangle/square a seat at `angleDeg` sits on. */
function rectSide(table: TableGeometry, angleDeg: number, gap: number): Side {
  const { width, height } = getTableDimensions(table);
  const theta = (angleDeg * Math.PI) / 180;
  const dx = Math.cos(theta);
  const dy = Math.sin(theta);
  const tx = Math.abs(dx) < 1e-9 ? Infinity : (width / 2 + gap) / Math.abs(dx);
  const ty = Math.abs(dy) < 1e-9 ? Infinity : (height / 2 + gap) / Math.abs(dy);
  if (ty <= tx) return dy < 0 ? 'top' : 'bottom';
  return dx > 0 ? 'right' : 'left';
}

/** Label placement next to a dot on a given side — the same offsets the automatic seats use. */
function sideLabel(side: Side, gx: number, gy: number, labelGap: number) {
  switch (side) {
    case 'top':
      return { tx: gx, ty: gy - labelGap + 2, textAnchor: 'middle' as const };
    case 'bottom':
      return { tx: gx, ty: gy + labelGap + 4, textAnchor: 'middle' as const };
    case 'right':
      return { tx: gx + labelGap, ty: gy + 3, textAnchor: 'start' as const };
    default:
      return { tx: gx - labelGap, ty: gy + 3, textAnchor: 'end' as const };
  }
}

/**
 * Distance between the table edge and a guest dot. Circle tables sit guests a
 * little closer (10 instead of 12 on screen); custom angles use the same gap so
 * a guest doesn't jump outwards when their automatic seat becomes a custom one.
 */
export function seatDotGap(table: TableGeometry, dotGap = GUEST_DOT_GAP): number {
  return getTableDimensions(table).type === 'circle' && dotGap === GUEST_DOT_GAP ? 10 : dotGap;
}

/**
 * Default evenly-spaced position for guest `i` of `guestCount` around the table
 * (used when no custom `seat_angle` is set).
 */
export function getDefaultGuestPos(
  table: TableGeometry,
  i: number,
  guestCount: number,
  dotGap = GUEST_DOT_GAP,
  labelGap = GUEST_LABEL_GAP,
): GuestPos {
  const { type, width, height } = getTableDimensions(table);
  const safeCount = Math.max(1, guestCount);

  let gx = 0;
  let gy = 0;
  let tx = 0;
  let ty = 0;
  let textAnchor: 'start' | 'middle' | 'end' = 'middle';

  if (type === 'circle') {
    const angle = (i / safeCount) * 2 * Math.PI - Math.PI / 2;
    const circleDotOffset = seatDotGap(table, dotGap);
    const circleLabelOffset = circleDotOffset + labelGap;
    gx = Math.cos(angle) * (width / 2 + circleDotOffset);
    gy = Math.sin(angle) * (width / 2 + circleDotOffset);
    tx = Math.cos(angle) * (width / 2 + circleLabelOffset);
    ty = Math.sin(angle) * (width / 2 + circleLabelOffset);
    textAnchor = Math.abs(angle) < Math.PI / 2 ? 'start' : 'end';
  } else if (type === 'rectangle') {
    if (i === 0) {
      // Left short side
      gx = -width / 2 - dotGap;
      gy = 0;
      tx = gx - labelGap;
      ty = gy + 3;
      textAnchor = 'end';
    } else if (i === 1) {
      // Right short side
      gx = width / 2 + dotGap;
      gy = 0;
      tx = gx + labelGap;
      ty = gy + 3;
      textAnchor = 'start';
    } else {
      // The rest on top and bottom
      const remaining = safeCount - 2;
      const onTop = Math.ceil(remaining / 2);
      const idx = i - 2;
      if (idx < onTop) {
        // Top long side
        const spacing = (width - 20) / (onTop > 1 ? onTop - 1 : 1);
        gx = onTop > 1 ? -width / 2 + 10 + idx * spacing : 0;
        gy = -height / 2 - dotGap;
        tx = gx;
        ty = gy - labelGap + 2;
        textAnchor = 'middle';
      } else {
        // Bottom long side
        const onBottom = remaining - onTop;
        const bIdx = idx - onTop;
        const spacing = (width - 20) / (onBottom > 1 ? onBottom - 1 : 1);
        gx = onBottom > 1 ? -width / 2 + 10 + bIdx * spacing : 0;
        gy = height / 2 + dotGap;
        tx = gx;
        ty = gy + labelGap + 4;
        textAnchor = 'middle';
      }
    }
  } else {
    // Square
    const perSide = Math.ceil(safeCount / 4);
    const side = Math.floor(i / perSide);
    const sIdx = i % perSide;
    const spacing = (width - 20) / (perSide > 1 ? perSide - 1 : 1);
    const offset = perSide > 1 ? -width / 2 + 10 + sIdx * spacing : 0;

    if (side === 0) {
      gx = offset;
      gy = -height / 2 - dotGap;
      tx = gx;
      ty = gy - labelGap + 2;
      textAnchor = 'middle';
    } else if (side === 1) {
      gx = width / 2 + dotGap;
      gy = offset;
      tx = gx + labelGap;
      ty = gy + 3;
      textAnchor = 'start';
    } else if (side === 2) {
      gx = offset;
      gy = height / 2 + dotGap;
      tx = gx;
      ty = gy + labelGap + 4;
      textAnchor = 'middle';
    } else {
      gx = -width / 2 - dotGap;
      gy = offset;
      tx = gx - labelGap;
      ty = gy + 3;
      textAnchor = 'end';
    }
  }

  return { gx, gy, tx, ty, textAnchor };
}

/**
 * Effective local position of a guest around a table:
 * uses their custom `seat_angle` if set, otherwise the default evenly-spaced slot.
 */
export function getGuestPos(
  table: TableGeometry,
  guest: GuestSeatInput,
  i: number,
  guestCount: number,
  dotGap = GUEST_DOT_GAP,
  labelGap = GUEST_LABEL_GAP,
): GuestPos {
  if (guest.seat_angle === null || guest.seat_angle === undefined) {
    return getDefaultGuestPos(table, i, guestCount, dotGap, labelGap);
  }
  // Same dot and label rules as the automatic seats, so a seat looks identical whether its angle
  // was saved or not.
  const gap = seatDotGap(table, dotGap);
  const dot = getPerimeterPoint(table, guest.seat_angle, gap);
  if (getTableDimensions(table).type === 'circle') {
    const label = getPerimeterPoint(table, guest.seat_angle, gap + labelGap);
    return { gx: dot.x, gy: dot.y, tx: label.x, ty: label.y, textAnchor: dot.dx > 1e-9 ? 'start' : 'end' };
  }
  return { gx: dot.x, gy: dot.y, ...sideLabel(rectSide(table, guest.seat_angle, gap), dot.x, dot.y, labelGap) };
}

/**
 * The angle to draw each guest at (same order as `guests`), or `null` for "use the automatic seat".
 *
 * A table nobody has arranged by hand keeps the automatic seats. Once some guests have custom
 * angles, anyone still without one (for example a guest added to the table later) is placed in
 * the middle of the widest empty gap, so they never land on top of someone.
 */
export function resolveSeatAngles(table: TableGeometry, guests: GuestSeatInput[]): Array<number | null> {
  if (!guests.some((g) => g.seat_angle !== null && g.seat_angle !== undefined)) {
    return guests.map(() => null);
  }
  const result: Array<number | null> = guests.map((g) => g.seat_angle ?? null);
  const taken = result.filter((a): a is number => a !== null);
  // Arc length along the seats' ring, so "widest gap" means the same on long and short sides.
  const ringPoint = (a: number) => getPerimeterPoint(table, a, seatDotGap(table));
  // Walks the arc from `from` to `to` (to > from); returns its length and the angle half-way along it.
  const walkArc = (from: number, to: number) => {
    const steps = Math.max(4, Math.ceil((to - from) / 2));
    const samples = [{ angle: from, len: 0 }];
    let prev = ringPoint(from);
    for (let s = 1; s <= steps; s++) {
      const angle = from + ((to - from) * s) / steps;
      const p = ringPoint(angle);
      samples.push({ angle, len: samples[s - 1].len + Math.hypot(p.x - prev.x, p.y - prev.y) });
      prev = p;
    }
    const len = samples[samples.length - 1].len;
    const half = samples.find((x) => x.len >= len / 2) ?? samples[samples.length - 1];
    return { len, mid: half.angle };
  };
  result.forEach((a, i) => {
    if (a !== null) return;
    const sorted = [...taken].map((x) => ((x % 360) + 360) % 360).sort((x, y) => x - y);
    let best = { len: -1, mid: 0 };
    sorted.forEach((from, k) => {
      const to = k + 1 < sorted.length ? sorted[k + 1] : sorted[0] + 360;
      const arc = walkArc(from, to);
      if (arc.len > best.len) best = arc;
    });
    const mid = ((best.mid % 360) + 360) % 360;
    result[i] = mid;
    taken.push(mid);
  });
  return result;
}

/** Rotate a 2D point around the origin by `angleDeg` degrees (clockwise in SVG coords). */
export function rotatePoint(x: number, y: number, angleDeg: number): { x: number; y: number } {
  if (!angleDeg) return { x, y };
  const rad = (angleDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  return {
    x: x * cos - y * sin,
    y: x * sin + y * cos,
  };
}

/**
 * Returns the clockwise angle in [0, 360) starting from 12 o'clock (top, -y axis)
 * for a point `(x, y)` in SVG coordinates.
 */
export function clockwiseAngleFromTop(x: number, y: number): number {
  const deg = (Math.atan2(y, x) * 180) / Math.PI; // -90 at top
  return (deg + 90 + 360) % 360;
}
