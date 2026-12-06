import { estimateTextWidth, layoutSeatLabels, orientLabel, type LabelInput } from '@/lib/seating/labels';
import { arrangeSeats, currentSeatAngles, seatSpacing, type SeatedGuest } from '@/lib/seating/arrange';
import { getGuestPos, rotatePoint } from '@/lib/seating/geometry';

function overlaps(a: { left: number; right: number; top: number; bottom: number }, b: typeof a) {
  return Math.min(a.right, b.right) - Math.max(a.left, b.left) > 0.01 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 0.01;
}

/** Labels for guests at the given angles round a table, placed the way the editor does it. */
function labelsAt(table: { type: string; width: number; height: number }, angles: number[], names: string[]): LabelInput[] {
  return angles.map((a, i) => {
    const p = getGuestPos(table, { seat_angle: a }, i, angles.length);
    return { id: `g${i}`, text: names[i % names.length], dot: { x: p.gx, y: p.gy }, label: { x: p.tx, y: p.ty }, anchor: p.textAnchor };
  });
}

const round = { type: 'circle', width: 120, height: 120 };
const rect = { type: 'rectangle', width: 220, height: 80 };
const NAMES = ['Alejandro Ortiz', 'María Gutiérrez', 'Inés Sánchez', 'Óscar Castro', 'Nuria Suárez', 'Ana'];

describe('estimateTextWidth', () => {
  it('grows with the text and the font size', () => {
    expect(estimateTextWidth('Ana', 10)).toBeLessThan(estimateTextWidth('Alejandro Ortiz', 10));
    expect(estimateTextWidth('Ana', 20)).toBeCloseTo(estimateTextWidth('Ana', 10) * 2);
  });

  it('allows for bold text and the ellipsis of shortened names', () => {
    expect(estimateTextWidth('Alejandro Ortiz', 10, true)).toBeGreaterThan(estimateTextWidth('Alejandro Ortiz', 10));
    expect(estimateTextWidth('Alejandro…', 10) - estimateTextWidth('Alejandro', 10)).toBeCloseTo(10);
  });
});

describe('layoutSeatLabels', () => {
  it('leaves names alone when nothing overlaps', () => {
    const items = labelsAt(round, [0, 180], NAMES);
    const out = layoutSeatLabels(items, { fontSize: 10 });
    for (const it of items) {
      expect(out.get(it.id)!.x).toBeCloseTo(it.label.x);
      expect(out.get(it.id)!.y).toBeCloseTo(it.label.y);
      expect(out.get(it.id)!.leader).toBeNull();
    }
  });

  it('moves one of two close names outward and adds a leader line', () => {
    // two guests next to each other just right of 12 o'clock: both names run to the right
    const items = labelsAt(round, [275, 297], NAMES);
    expect(overlaps(layoutSeatLabels(items, { fontSize: 10, maxSteps: 0 }).get('g0')!.box, layoutSeatLabels(items, { fontSize: 10, maxSteps: 0 }).get('g1')!.box)).toBe(true);
    const out = layoutSeatLabels(items, { fontSize: 10 });
    expect(overlaps(out.get('g0')!.box, out.get('g1')!.box)).toBe(false);
    const moved = [...out.values()].filter((l) => l.leader);
    expect(moved).toHaveLength(1);
  });

  it('separates names along the long side of a rectangle', () => {
    // five guests along the top, at the editor's minimum spacing
    const items = labelsAt(rect, [228, 247, 270, 293, 312], NAMES);
    const out = layoutSeatLabels(items, { fontSize: 10 });
    const boxes = [...out.values()].map((l) => l.box);
    for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) expect(overlaps(boxes[i], boxes[j])).toBe(false);
  });

  it('keeps names clear of each other on full tables after a drag', () => {
    for (const table of [round, rect, { type: 'square', width: 100, height: 100 }]) {
      const guests: SeatedGuest[] = Array.from({ length: 10 }, (_, i) => ({ id: `g${i}` }));
      const angles = currentSeatAngles(table, guests);
      const out = arrangeSeats({ table, angles, blockIds: ['g0'], anchorId: 'g0', delta: 20, mode: 'nudge', minDistance: seatSpacing(table, 10) });
      const items = labelsAt(table, guests.map((g) => out.get(g.id)!), NAMES);
      const placed = layoutSeatLabels(items, { fontSize: 10 });
      const boxes = [...placed.values()].map((l) => l.box);
      for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) expect(overlaps(boxes[i], boxes[j])).toBe(false);
    }
  });

  it('does not draw a moved name\'s line through the name it moved away from, when there is room', () => {
    const items = labelsAt(round, [275, 297], NAMES);
    const out = layoutSeatLabels(items, { fontSize: 10 });
    const moved = items.find((it) => out.get(it.id)!.leader)!;
    const other = out.get(items.find((it) => it !== moved)!.id)!.box;
    const end = out.get(moved.id)!.leader!;
    for (let t = 0.02; t < 1; t += 0.02) {
      const x = moved.dot.x + (end.x - moved.dot.x) * t;
      const y = moved.dot.y + (end.y - moved.dot.y) * t;
      expect(x > other.left && x < other.right && y > other.top && y < other.bottom).toBe(false);
    }
  });

  it('keeps names off their own dots on turned tables', () => {
    const square = { type: 'square', width: 100, height: 100 };
    for (const table of [rect, square, round]) {
      for (const rotation of [30, 45, 90, 135]) {
        const angles = Array.from({ length: 8 }, (_, i) => i * 45 + 10);
        const items = angles.map((a, i) => {
          const p = getGuestPos(table, { seat_angle: a }, i, angles.length);
          const dot = rotatePoint(p.gx, p.gy, rotation);
          const o = orientLabel(dot, rotatePoint(p.tx, p.ty, rotation));
          return { id: `g${i}`, text: NAMES[i % NAMES.length], dot, label: o.label, anchor: o.anchor };
        });
        const out = layoutSeatLabels(items, { fontSize: 10, dotRadius: 8 });
        for (const it of items) {
          const b = out.get(it.id)!.box;
          const d = Math.hypot(Math.max(b.left - it.dot.x, 0, it.dot.x - b.right), Math.max(b.top - it.dot.y, 0, it.dot.y - b.bottom));
          expect(d).toBeGreaterThanOrEqual(8);
        }
      }
    }
  });

  it('keeps every name\'s anchor', () => {
    const items = labelsAt(round, [0, 10, 20, 180], NAMES);
    const out = layoutSeatLabels(items, { fontSize: 10 });
    for (const it of items) expect(out.get(it.id)!.anchor).toBe(it.anchor);
  });
});
