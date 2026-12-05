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
 * Point on a table's perimeter (circle/rectangle/square) along the ray at `angleDeg`,
 * pushed out by `gap` units.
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

  // Rectangle/square: scale the ray until it hits the box boundary, then push out by `gap`.
  const hw = width / 2;
  const hh = height / 2;
  let t: number;
  if (Math.abs(dx) < 1e-6) {
    t = hh / Math.abs(dy);
  } else if (Math.abs(dy) < 1e-6) {
    t = hw / Math.abs(dx);
  } else {
    t = Math.min(hw / Math.abs(dx), hh / Math.abs(dy));
  }
  return { x: dx * t + dx * gap, y: dy * t + dy * gap, dx, dy };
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
    const circleDotOffset = dotGap === GUEST_DOT_GAP ? 10 : dotGap;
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
  const dot = getPerimeterPoint(table, guest.seat_angle, dotGap);
  const label = getPerimeterPoint(table, guest.seat_angle, dotGap + labelGap);
  let textAnchor: 'start' | 'middle' | 'end' = 'middle';
  if (dot.dx > 0.3) textAnchor = 'start';
  else if (dot.dx < -0.3) textAnchor = 'end';
  const tyNudge = dot.dy < -0.3 ? -4 : dot.dy > 0.3 ? 8 : 4;
  return { gx: dot.x, gy: dot.y, tx: label.x, ty: label.y + tyNudge, textAnchor };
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
