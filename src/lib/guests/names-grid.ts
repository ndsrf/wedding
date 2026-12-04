/**
 * Guest Names Grid - Pure Logic
 *
 * Spreadsheet-like operations behind the "edit names in grid" popup: clipboard
 * (de)serialisation compatible with Excel / Google Sheets, pasting, clearing,
 * sorting and change detection. No React or server dependencies.
 *
 * Grid layout: one row per family. Column 0 is the family name, columns 1..N
 * are the member names. A row only has as many cells as the family has members,
 * so any column beyond that length does not exist for that row.
 */

import { compareNames } from './ordering';

export interface GridFamily {
  id: string;
  name: string;
  members: Array<{ id: string; name: string }>;
}

/** familyId → [familyName, member1Name, member2Name, ...] */
export type GridValues = Record<string, string[]>;

/** Inclusive rectangle, in visual (sorted) row indices. */
export interface GridRange {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

export type SortDirection = 'asc' | 'desc';

export interface FamilyNameChange {
  id: string;
  name?: string;
  members?: Array<{ id: string; name: string }>;
}

export function buildGridValues(families: GridFamily[]): GridValues {
  return Object.fromEntries(
    families.map((f) => [f.id, [f.name, ...f.members.map((m) => m.name)]]),
  );
}

export function getColumnCount(families: GridFamily[]): number {
  return 1 + families.reduce((max, f) => Math.max(max, f.members.length), 0);
}

// ----------------------------------------------------------------------------
// Clipboard
// ----------------------------------------------------------------------------

/** Serialise a block of cells as tab-separated text, quoting like Excel does. */
export function serializeClipboard(matrix: string[][]): string {
  const text = matrix
    .map((row) =>
      row
        .map((cell) =>
          /[\t\r\n]/.test(cell) || cell.startsWith('"')
            ? `"${cell.replace(/"/g, '""')}"`
            : cell,
        )
        .join('\t'),
    )
    .join('\n');
  // Terminate multi-row (or blank) blocks as spreadsheets do: otherwise the parser
  // would take the separator before an empty last row for the terminator and drop it
  return matrix.length > 1 || text === '' ? `${text}\n` : text;
}

/** Matches a complete quoted field: quotes doubled inside, followed by a delimiter or the end. */
const QUOTED_FIELD = /"((?:[^"]|"")*)"(?=[\t\r\n]|$)/y;
const PLAIN_FIELD = /[^\t\r\n]*/y;

/** Parse tab-separated clipboard text into rows of cells. */
export function parseClipboard(text: string): string[][] {
  if (!text) return [];

  const rows: string[][] = [];
  let row: string[] = [];
  let pos = 0;

  for (;;) {
    QUOTED_FIELD.lastIndex = pos;
    const quoted = QUOTED_FIELD.exec(text);
    if (quoted) {
      row.push(quoted[1].replace(/""/g, '"'));
      pos = QUOTED_FIELD.lastIndex;
    } else {
      PLAIN_FIELD.lastIndex = pos;
      row.push(PLAIN_FIELD.exec(text)![0]);
      pos = PLAIN_FIELD.lastIndex;
    }

    if (pos >= text.length) {
      rows.push(row);
      return rows;
    }

    if (text[pos] === '\t') {
      pos += 1;
      continue;
    }

    pos += text.startsWith('\r\n', pos) ? 2 : 1;
    rows.push(row);
    row = [];
    // Spreadsheets terminate the last row with a newline; it is not an extra row.
    if (pos >= text.length) return rows;
  }
}

// ----------------------------------------------------------------------------
// Grid operations
// ----------------------------------------------------------------------------

export function readRange(values: GridValues, order: string[], range: GridRange): string[][] {
  return order
    .slice(range.top, range.bottom + 1)
    .map((id) =>
      Array.from(
        { length: range.right - range.left + 1 },
        (_, i) => values[id][range.left + i] ?? '',
      ),
    );
}

/** Returns a copy of `values` with one cell replaced. Unchanged rows keep their identity. */
export function setCell(values: GridValues, familyId: string, col: number, value: string): GridValues {
  const row = values[familyId];
  if (col >= row.length || row[col] === value) return values;
  const nextRow = row.slice();
  nextRow[col] = value;
  return { ...values, [familyId]: nextRow };
}

export function clearRange(values: GridValues, order: string[], range: GridRange): GridValues {
  let next = values;
  for (let r = range.top; r <= range.bottom; r++) {
    for (let c = range.left; c <= range.right; c++) {
      next = setCell(next, order[r], c, '');
    }
  }
  return next;
}

export interface PasteResult {
  values: GridValues;
  /** Area covered by the paste, to be selected afterwards. */
  range: GridRange;
  /** Non-empty clipboard values that had no cell to go into. */
  skipped: number;
}

/**
 * Paste clipboard cells over the grid starting at the top-left of the selection.
 * A single copied value fills the whole selection, as spreadsheets do.
 */
export function pasteIntoGrid(
  values: GridValues,
  order: string[],
  columnCount: number,
  selection: GridRange,
  matrix: string[][],
): PasteResult {
  if (matrix.length === 0 || order.length === 0) {
    return { values, range: selection, skipped: 0 };
  }

  const isFill =
    matrix.length === 1 &&
    matrix[0].length === 1 &&
    (selection.bottom > selection.top || selection.right > selection.left);

  const height = isFill ? selection.bottom - selection.top + 1 : matrix.length;
  const width = isFill
    ? selection.right - selection.left + 1
    : Math.max(...matrix.map((row) => row.length));

  let next = values;
  let skipped = 0;

  for (let r = 0; r < height; r++) {
    for (let c = 0; c < width; c++) {
      const raw = isFill ? matrix[0][0] : matrix[r][c];
      if (raw === undefined) continue;
      const value = raw.replace(/[\t\r\n]+/g, ' ').trim();

      const familyId = order[selection.top + r];
      const col = selection.left + c;
      if (familyId === undefined || col >= next[familyId].length) {
        if (value && !isFill) skipped += 1;
        continue;
      }
      next = setCell(next, familyId, col, value);
    }
  }

  return {
    values: next,
    range: {
      top: selection.top,
      left: selection.left,
      bottom: Math.min(order.length - 1, selection.top + height - 1),
      right: Math.min(columnCount - 1, selection.left + width - 1),
    },
    skipped,
  };
}

/** Sort rows by one column. Empty cells always go last, whatever the direction. */
export function sortRowOrder(
  values: GridValues,
  order: string[],
  col: number,
  direction: SortDirection,
): string[] {
  const sign = direction === 'asc' ? 1 : -1;

  return order.slice().sort((a, b) => {
    const left = (values[a][col] ?? '').trim();
    const right = (values[b][col] ?? '').trim();
    if (!left || !right) return Number(!left) - Number(!right);
    return sign * compareNames(left, right);
  });
}

// ----------------------------------------------------------------------------
// Change detection
// ----------------------------------------------------------------------------

/** True when the cell differs from what was loaded, ignoring surrounding spaces typed by the user. */
export function isCellChanged(original: string, current: string): boolean {
  return current !== original && current.trim() !== original;
}

export interface NameChanges {
  /** Only the families and members that changed, ready to be sent to the API. */
  families: FamilyNameChange[];
  /** Number of modified cells. */
  changedCells: number;
  /** Modified cells left empty, which block saving. */
  emptyCells: number;
}

export function getNameChanges(families: GridFamily[], values: GridValues): NameChanges {
  const result: NameChanges = { families: [], changedCells: 0, emptyCells: 0 };

  const check = (original: string, current: string): string | null => {
    if (!isCellChanged(original, current)) return null;
    const value = current.trim();
    result.changedCells += 1;
    if (!value) result.emptyCells += 1;
    return value;
  };

  for (const family of families) {
    const row = values[family.id];
    const name = check(family.name, row[0]);
    const members = family.members.flatMap((member, i) => {
      const value = check(member.name, row[i + 1]);
      return value === null ? [] : [{ id: member.id, name: value }];
    });

    if (name === null && members.length === 0) continue;
    result.families.push({
      id: family.id,
      ...(name !== null && { name }),
      ...(members.length > 0 && { members }),
    });
  }

  return result;
}
