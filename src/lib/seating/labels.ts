/**
 * Guest name placement around a table, shared by the seating editor and the seating PDF.
 *
 * Each caller computes where a name would normally go (next to its dot, pointing away from the
 * table). This module then resolves overlaps: names are placed one by one going round the table,
 * and a name that would cover a name already placed (or another guest's dot) is moved to the
 * nearest clear spot further out (one line at a time) or further along the way it reads. Moved names get a short leader line back to their dot;
 * spots where that line would cross another name are avoided when possible. Callers draw all
 * leader lines underneath all names (and names on a background-coloured backing) so a line that
 * can't avoid a name never runs through its letters.
 *
 * All coordinates are in the drawing's own frame (text is horizontal), relative to the table centre.
 */

export type TextAnchor = 'start' | 'middle' | 'end';

export interface LabelInput {
  id: string;
  text: string;
  /** Centre of the guest's dot. */
  dot: { x: number; y: number };
  /** Where the name would normally go (text baseline point, interpreted with `anchor`). */
  label: { x: number; y: number };
  anchor: TextAnchor;
  /** Drawn in a bold font (wider). */
  bold?: boolean;
}

export interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface PlacedLabel {
  x: number;
  y: number;
  anchor: TextAnchor;
  box: Box;
  /** Point on the name's box nearest the dot, when the name had to move away from its usual place. */
  leader: { x: number; y: number } | null;
}

export interface LabelOptions {
  fontSize: number;
  /** Radius of the guest dots, so names don't cover other guests' dots. */
  dotRadius?: number;
  /** How many lines outward (and twice as many letter widths sideways) a name may move before giving up and taking the least-bad spot. */
  maxSteps?: number;
}

// Approximate glyph widths (fraction of the font size) for a Helvetica/Arial-like sans font.
const NARROW = new Set([...'iIjlt.,;:\'!|()[]f ']);
const WIDE = new Set([...'mwMW@%']);

/** Estimated width of `text` at `fontSize` in a Helvetica/Arial-like font. */
export function estimateTextWidth(text: string, fontSize: number, bold = false): number {
  let w = 0;
  for (const ch of text) {
    if (ch === '…') w += 1.0;
    else if (NARROW.has(ch)) w += 0.3;
    else if (WIDE.has(ch)) w += 0.85;
    else if (ch !== ch.toLowerCase()) w += 0.68; // capitals (also accented ones)
    else w += 0.54;
  }
  return w * fontSize * (bold ? 1.1 : 1);
}

/**
 * Text direction and baseline for a name drawn horizontally next to a dot at `dot` (relative to
 * the table centre, in the drawing's frame): names to the right of the table start at their
 * point, names to the left end there, names above/below are centred. `label` is the name's point
 * before any adjustment. Used for rotated tables, where the table's own frame can't tell.
 */
export function orientLabel(
  dot: { x: number; y: number },
  label: { x: number; y: number },
): { label: { x: number; y: number }; anchor: TextAnchor } {
  const len = Math.hypot(dot.x, dot.y) || 1;
  const ux = dot.x / len;
  const uy = dot.y / len;
  const anchor: TextAnchor = ux > 0.25 ? 'start' : ux < -0.25 ? 'end' : 'middle';
  // Baseline nudge so names sit clear of the dot above and below it.
  const tyAdj = uy < -0.5 ? -3 : uy > 0.5 ? 7 : 3;
  return { label: { x: label.x, y: label.y + tyAdj }, anchor };
}

function labelBox(text: string, x: number, y: number, anchor: TextAnchor, fontSize: number, bold?: boolean): Box {
  const w = estimateTextWidth(text, fontSize, bold);
  const left = anchor === 'start' ? x : anchor === 'middle' ? x - w / 2 : x - w;
  const pad = fontSize * 0.1;
  return { left: left - pad, right: left + w + pad, top: y - fontSize * 0.8 - pad, bottom: y + fontSize * 0.22 + pad };
}

/** Whether the segment p→q passes through the box (Liang–Barsky clipping). */
function segmentCrossesBox(p: { x: number; y: number }, q: { x: number; y: number }, b: Box): boolean {
  let t0 = 0;
  let t1 = 1;
  const dx = q.x - p.x;
  const dy = q.y - p.y;
  const edges: Array<[number, number]> = [
    [-dx, p.x - b.left],
    [dx, b.right - p.x],
    [-dy, p.y - b.top],
    [dy, b.bottom - p.y],
  ];
  for (const [pp, qq] of edges) {
    if (pp === 0) {
      if (qq < 0) return false;
    } else {
      const r = qq / pp;
      if (pp < 0) t0 = Math.max(t0, r);
      else t1 = Math.min(t1, r);
      if (t0 > t1) return false;
    }
  }
  return t1 - t0 > 1e-3;
}

/** Distance from a point to the nearest point of a box (0 inside). */
function distanceToBox(p: { x: number; y: number }, b: Box): number {
  const dx = Math.max(b.left - p.x, 0, p.x - b.right);
  const dy = Math.max(b.top - p.y, 0, p.y - b.bottom);
  return Math.hypot(dx, dy);
}

/**
 * Moves a name's usual spot just far enough that it doesn't cover its own dot: sideways for names
 * to the left/right of their dot, up or down for centred ones. Needed on turned tables, where the
 * table's own label spot can end up beside the dot instead of beyond it.
 */
function clearOwnDot(it: LabelInput, fontSize: number, dotRadius: number): { x: number; y: number } {
  const clearance = dotRadius + 1;
  let { x, y } = it.label;
  const up = it.label.y - it.dot.y < 0 || (it.label.y === it.dot.y && it.dot.y < 0);
  for (let guard = 0; guard < 200; guard++) {
    if (distanceToBox(it.dot, labelBox(it.text, x, y, it.anchor, fontSize, it.bold)) >= clearance) break;
    if (it.anchor === 'start') x += 0.5;
    else if (it.anchor === 'end') x -= 0.5;
    else y += up ? -0.5 : 0.5;
  }
  return { x, y };
}

function overlapArea(a: Box, b: Box): number {
  const w = Math.min(a.right, b.right) - Math.max(a.left, b.left);
  const h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
  return w > 0 && h > 0 ? w * h : 0;
}

/** Places every name so that names don't overlap each other or other guests' dots. */
export function layoutSeatLabels(items: LabelInput[], options: LabelOptions): Map<string, PlacedLabel> {
  const { fontSize } = options;
  const dotRadius = options.dotRadius ?? fontSize * 0.8;
  const maxSteps = options.maxSteps ?? 4;
  const step = fontSize * 1.3; // a bit more than a name's box height, so levels never touch
  const result = new Map<string, PlacedLabel>();

  const dotBoxes = items.map((it) => ({
    id: it.id,
    box: { left: it.dot.x - dotRadius, right: it.dot.x + dotRadius, top: it.dot.y - dotRadius, bottom: it.dot.y + dotRadius },
  }));

  // Clockwise from 12 o'clock, so staggering alternates naturally between neighbours.
  const order = [...items].sort((a, b) => {
    const angle = (p: { x: number; y: number }) => ((Math.atan2(p.y, p.x) * 180) / Math.PI + 450) % 360;
    return angle(a.dot) - angle(b.dot);
  });

  // A leader line crossing a name costs about as much as a small overlap: worth one more step out.
  const crossingCost = fontSize * fontSize * 0.5;
  const placedBoxes: Box[] = [];
  const placedLeaders: Array<{ from: { x: number; y: number }; to: { x: number; y: number } }> = [];
  const leaderTo = (dot: { x: number; y: number }, box: Box) => ({
    x: Math.min(Math.max(dot.x, box.left), box.right),
    y: Math.min(Math.max(dot.y, box.top), box.bottom),
  });
  for (const item of order) {
    const it = { ...item, label: clearOwnDot(item, fontSize, dotRadius) };
    // Move away from the table along the dot -> name direction (or the centre -> dot direction).
    let dx = it.label.x - it.dot.x;
    let dy = it.label.y - it.dot.y;
    let len = Math.hypot(dx, dy);
    if (len < 1e-6) {
      dx = it.dot.x;
      dy = it.dot.y;
      len = Math.hypot(dx, dy) || 1;
    }
    const ux = dx / len;
    const uy = dy / len;

    // Candidate spots: `k` lines further out, and `j` steps sideways in the direction the text
    // runs (both ways for centred names), nearest first. The first spot that is clear wins;
    // otherwise the one with the least overlap.
    const sideways = it.anchor === 'start' ? [1] : it.anchor === 'end' ? [-1] : [1, -1];
    const candidates: Array<{ k: number; x: number; y: number }> = [];
    for (let k = 0; k <= maxSteps; k++) {
      for (let j = 0; j <= maxSteps * 2; j++) {
        for (const dir of j === 0 ? [0] : sideways) {
          candidates.push({
            k: k + j,
            x: it.label.x + ux * step * k + dir * j * fontSize,
            y: it.label.y + uy * step * k,
          });
        }
      }
    }
    const displacement = (c: { x: number; y: number }) => Math.hypot(c.x - it.label.x, c.y - it.label.y);
    candidates.sort((a, b) => displacement(a) - displacement(b));

    let best: { k: number; cost: number; x: number; y: number; box: Box } | null = null;
    for (const { k, x, y } of candidates) {
      const box = labelBox(it.text, x, y, it.anchor, fontSize, it.bold);
      let cost = 0;
      for (const other of placedBoxes) cost += overlapArea(box, other);
      for (const d of dotBoxes) if (d.id !== it.id) cost += overlapArea(box, d.box);
      if (k > 0) {
        const end = leaderTo(it.dot, box);
        for (const other of placedBoxes) if (segmentCrossesBox(it.dot, end, other)) cost += crossingCost;
      }
      for (const l of placedLeaders) if (segmentCrossesBox(l.from, l.to, box)) cost += crossingCost;
      if (!best || cost < best.cost - 1e-6) best = { k, cost, x, y, box };
      if (cost === 0) break;
    }
    const chosen = best!;
    placedBoxes.push(chosen.box);
    const leader = chosen.k === 0 ? null : leaderTo(it.dot, chosen.box);
    if (leader) placedLeaders.push({ from: it.dot, to: leader });
    result.set(it.id, { x: chosen.x, y: chosen.y, anchor: it.anchor, box: chosen.box, leader });
  }
  return result;
}
