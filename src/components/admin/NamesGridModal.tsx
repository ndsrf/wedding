/**
 * Names Grid Modal Component
 *
 * Spreadsheet-like popup to quickly edit every family name and member name.
 * Supports sorting by column, range / column selection, and copy & paste to and
 * from Excel. Nothing is persisted until the user presses save.
 *
 * Keyboard focus always sits on a single <input> placed in the active cell. In
 * navigation mode its text is fully selected (typing replaces the cell) and
 * clipboard events act on the grid selection; in edit mode it behaves as a
 * normal text input.
 */

'use client';

import React, { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import {
  buildGridValues,
  clearRange,
  getColumnCount,
  getNameChanges,
  isCellChanged,
  parseClipboard,
  pasteIntoGrid,
  readRange,
  serializeClipboard,
  setCell,
  sortRowOrder,
  type GridFamily,
  type GridRange,
  type GridValues,
  type SortDirection,
} from '@/lib/guests/names-grid';

interface NamesGridModalProps {
  /** Names endpoint (GET all names, PATCH changed names) */
  endpoint: string;
  onClose: () => void;
  /** Called after a successful save with the number of families updated */
  onSaved: (updatedFamilies: number) => void;
}

interface Cell {
  row: number;
  col: number;
}

/** `anchor` is the active cell; `focus` is the opposite corner of the selection. */
interface Selection {
  anchor: Cell;
  focus: Cell;
}

type DragMode = 'cells' | 'columns' | null;

const MAX_UNDO_STEPS = 100;

function toRange({ anchor, focus }: Selection): GridRange {
  return {
    top: Math.min(anchor.row, focus.row),
    bottom: Math.max(anchor.row, focus.row),
    left: Math.min(anchor.col, focus.col),
    right: Math.max(anchor.col, focus.col),
  };
}

// ============================================================================
// ROW
// ============================================================================

interface GridRowProps {
  family: GridFamily;
  rowIndex: number;
  values: string[];
  columnCount: number;
  /** Selected column span in this row, or -1 when the row is outside the selection */
  selectedFrom: number;
  selectedTo: number;
  /** Column holding the input, or -1 */
  activeCol: number;
  editor: React.ReactNode;
  onCellMouseDown: (event: React.MouseEvent, cell: Cell) => void;
  onCellMouseEnter: (cell: Cell) => void;
  onCellDoubleClick: (cell: Cell) => void;
}

const GridRow = memo(function GridRow({
  family,
  rowIndex,
  values,
  columnCount,
  selectedFrom,
  selectedTo,
  activeCol,
  editor,
  onCellMouseDown,
  onCellMouseEnter,
  onCellDoubleClick,
}: GridRowProps) {
  return (
    <tr>
      <th
        scope="row"
        className="sticky left-0 z-10 w-12 border-b border-r border-gray-200 bg-gray-50 px-2 text-right text-xs font-normal text-gray-500"
      >
        {rowIndex + 1}
      </th>
      {Array.from({ length: columnCount }, (_, col) => {
        const exists = col < values.length;
        const value = values[col] ?? '';
        const original = col === 0 ? family.name : family.members[col - 1]?.name;
        const changed = exists && isCellChanged(original ?? '', value);
        const selected = col >= selectedFrom && col <= selectedTo;
        const active = col === activeCol;

        let background = 'bg-white';
        if (!exists) background = selected ? 'bg-blue-100' : 'bg-gray-100';
        else if (changed && !value.trim()) background = 'bg-red-100';
        else if (selected && !active) background = 'bg-blue-100';
        else if (changed) background = 'bg-amber-100';

        // The family name stays visible when scrolling sideways (not on narrow screens)
        const position = col === 0 ? 'relative sm:sticky sm:left-12 sm:z-10 font-medium' : 'relative';

        return (
          <td
            key={col}
            data-cell={`${rowIndex}-${col}`}
            aria-selected={selected}
            onMouseDown={(e) => onCellMouseDown(e, { row: rowIndex, col })}
            onMouseEnter={() => onCellMouseEnter({ row: rowIndex, col })}
            onDoubleClick={() => onCellDoubleClick({ row: rowIndex, col })}
            className={`h-9 cursor-cell select-none border-b border-r border-gray-200 px-2 text-sm text-gray-900 ${position} ${background}`}
          >
            <div className="truncate" title={value}>{value}</div>
            {active && editor}
          </td>
        );
      })}
    </tr>
  );
});

// ============================================================================
// MODAL
// ============================================================================

export function NamesGridModal({ endpoint, onClose, onSaved }: NamesGridModalProps) {
  const t = useTranslations();
  const [families, setFamilies] = useState<GridFamily[]>([]);
  const [values, setValues] = useState<GridValues>({});
  const [order, setOrder] = useState<string[]>([]);
  const [sort, setSort] = useState<{ col: number; direction: SortDirection } | null>(null);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [editing, setEditing] = useState(false);
  const [undoStack, setUndoStack] = useState<GridValues[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [skipped, setSkipped] = useState(0);

  const inputRef = useRef<HTMLInputElement>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<DragMode>(null);

  const columnCount = useMemo(() => getColumnCount(families), [families]);
  const familiesById = useMemo(() => new Map(families.map((f) => [f.id, f])), [families]);
  const changes = useMemo(() => getNameChanges(families, values), [families, values]);
  const range = selection ? toRange(selection) : null;
  const lastRow = order.length - 1;
  const lastCol = columnCount - 1;

  // Latest state for the row handlers, which must keep a stable identity
  const stateRef = useRef({ selection, editing });
  stateRef.current = { selection, editing };

  useEffect(() => {
    // A superseded request must never overwrite the grid: it would discard edits
    const controller = new AbortController();

    const load = async () => {
      setLoading(true);
      setLoadFailed(false);
      try {
        const response = await fetch(endpoint, { signal: controller.signal });
        const data = await response.json();
        if (!data.success) throw new Error(data.error?.message);
        if (controller.signal.aborted) return;
        const loaded: GridFamily[] = data.data.families;
        setFamilies(loaded);
        setValues(buildGridValues(loaded));
        setOrder(loaded.map((f) => f.id));
        setSelection(loaded.length > 0 ? { anchor: { row: 0, col: 0 }, focus: { row: 0, col: 0 } } : null);
      } catch (error) {
        if (controller.signal.aborted) return;
        console.error('Error loading guest names:', error);
        setLoadFailed(true);
      }
      setLoading(false);
    };

    load();
    return () => controller.abort();
  }, [endpoint, loadAttempt]);

  useEffect(() => {
    const stopDrag = () => { dragRef.current = null; };
    window.addEventListener('mouseup', stopDrag);
    return () => window.removeEventListener('mouseup', stopDrag);
  }, []);

  // Keep focus on the active cell; preselect its text so typing replaces it
  useLayoutEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    input.focus({ preventScroll: true });
    if (!editing) input.select();
  }, [selection, editing, order]);

  // -------------------------------------------------------------------------
  // GRID OPERATIONS
  // -------------------------------------------------------------------------

  /** Apply a modification to the grid, remembering the previous state for undo */
  const commit = (next: GridValues) => {
    if (next === values) return;
    setUndoStack((stack) => [...stack.slice(1 - MAX_UNDO_STEPS), values]);
    setValues(next);
    setSaveError(null);
    setSkipped(0);
  };

  const undo = () => {
    const previous = undoStack[undoStack.length - 1];
    if (!previous) return;
    setValues(previous);
    setUndoStack((stack) => stack.slice(0, -1));
    setEditing(false);
    setSkipped(0);
    // A new selection object returns focus from the undo button to the grid
    setSelection((current) => current && { ...current });
  };

  const scrollToCell = ({ row, col }: Cell) => {
    gridRef.current
      ?.querySelector(`[data-cell="${row}-${col}"]`)
      ?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  };

  const select = (anchor: Cell, focus: Cell = anchor) => {
    setSelection({ anchor, focus });
    setEditing(false);
  };

  const move = (rowDelta: number, colDelta: number, extend = false) => {
    if (!selection) return;
    const from = extend ? selection.focus : selection.anchor;
    const target = {
      row: Math.max(0, Math.min(lastRow, from.row + rowDelta)),
      col: Math.max(0, Math.min(lastCol, from.col + colDelta)),
    };
    select(extend ? selection.anchor : target, target);
    scrollToCell(target);
  };

  /** Next cell in reading order, or null at either end of the grid */
  const adjacentCell = (step: 1 | -1): Cell | null => {
    if (!selection) return null;
    const index = selection.anchor.row * columnCount + selection.anchor.col + step;
    if (index < 0 || index >= order.length * columnCount) return null;
    return { row: Math.floor(index / columnCount), col: index % columnCount };
  };

  const startEditing = (cell: Cell) => {
    const row = values[order[cell.row]];
    if (cell.col >= row.length) return;
    // Snapshot so that Escape and undo can restore the cell
    setUndoStack((stack) => [...stack.slice(1 - MAX_UNDO_STEPS), values]);
    setSelection({ anchor: cell, focus: cell });
    setEditing(true);
    requestAnimationFrame(() => {
      const input = inputRef.current;
      input?.setSelectionRange(input.value.length, input.value.length);
    });
  };

  const handleSort = (col: number) => {
    const direction: SortDirection = sort?.col === col && sort.direction === 'asc' ? 'desc' : 'asc';
    setSort({ col, direction });
    setOrder(sortRowOrder(values, order, col, direction));
    setEditing(false);
  };

  const selectColumn = (col: number, extend: boolean) => {
    if (lastRow < 0) return;
    const startCol = extend && selection ? selection.anchor.col : col;
    select({ row: 0, col: startCol }, { row: lastRow, col });
  };

  const selectAll = () => {
    if (lastRow < 0) return;
    select({ row: 0, col: 0 }, { row: lastRow, col: lastCol });
  };

  // -------------------------------------------------------------------------
  // MOUSE
  // -------------------------------------------------------------------------

  const handleCellMouseDown = useCallback((event: React.MouseEvent, cell: Cell) => {
    if (event.button !== 0) return;
    const { selection: current, editing: isEditing } = stateRef.current;
    const onActive = current?.anchor.row === cell.row && current.anchor.col === cell.col;
    // While editing, clicks inside the cell place the caret as usual
    if (isEditing && onActive) return;

    event.preventDefault();
    dragRef.current = 'cells';
    setSelection({ anchor: event.shiftKey && current ? current.anchor : cell, focus: cell });
    setEditing(false);
  }, []);

  const handleCellMouseEnter = useCallback((cell: Cell) => {
    if (dragRef.current === 'cells') {
      setSelection((current) => current && { anchor: current.anchor, focus: cell });
    } else if (dragRef.current === 'columns') {
      setSelection((current) => current && { anchor: current.anchor, focus: { row: current.focus.row, col: cell.col } });
    }
  }, []);

  // startEditing changes on every render, so reach it through a ref
  const startEditingRef = useRef(startEditing);
  startEditingRef.current = startEditing;
  const handleCellDoubleClick = useCallback((cell: Cell) => {
    if (!stateRef.current.editing) startEditingRef.current(cell);
  }, []);

  // -------------------------------------------------------------------------
  // KEYBOARD & CLIPBOARD
  // -------------------------------------------------------------------------

  const handleKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (!selection || event.nativeEvent.isComposing) return;
    const { key, shiftKey } = event;
    const command = event.ctrlKey || event.metaKey;

    if (key === 'Tab') {
      const target = adjacentCell(shiftKey ? -1 : 1);
      // At the ends of the grid let Tab leave it, to reach the buttons
      if (!target) return;
      event.preventDefault();
      select(target);
      scrollToCell(target);
      return;
    }

    if (key === 'Enter') {
      event.preventDefault();
      move(shiftKey ? -1 : 1, 0);
      return;
    }

    if (editing) {
      if (key === 'Escape') {
        event.preventDefault();
        undo();
      }
      return;
    }

    const arrows: Record<string, [number, number]> = {
      ArrowUp: [-1, 0],
      ArrowDown: [1, 0],
      ArrowLeft: [0, -1],
      ArrowRight: [0, 1],
    };

    if (arrows[key]) {
      event.preventDefault();
      const [rows, cols] = arrows[key];
      // Ctrl/Cmd + arrow jumps to the edge of the grid
      move(rows * (command ? order.length : 1), cols * (command ? columnCount : 1), shiftKey);
    } else if (key === 'Home' || key === 'End') {
      event.preventDefault();
      move(0, key === 'Home' ? -columnCount : columnCount, shiftKey);
    } else if (key === 'F2') {
      event.preventDefault();
      startEditing(selection.anchor);
    } else if (key === 'Delete' || key === 'Backspace') {
      event.preventDefault();
      commit(clearRange(values, order, toRange(selection)));
    } else if (command && key.toLowerCase() === 'a') {
      event.preventDefault();
      selectAll();
    } else if (command && key.toLowerCase() === 'z') {
      event.preventDefault();
      undo();
    }
  };

  const handleChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    if (!selection) return;
    const familyId = order[selection.anchor.row];
    const next = setCell(values, familyId, selection.anchor.col, event.target.value);
    if (next === values) return;

    if (editing) {
      setValues(next);
      setSaveError(null);
    } else {
      // Typing over a selected cell starts editing it
      commit(next);
      setSelection({ anchor: selection.anchor, focus: selection.anchor });
      setEditing(true);
    }
  };

  const handleCopy = (event: React.ClipboardEvent) => {
    if (editing || !range) return;
    event.preventDefault();
    event.clipboardData.setData('text/plain', serializeClipboard(readRange(values, order, range)));
  };

  const handleCut = (event: React.ClipboardEvent) => {
    if (editing || !range) return;
    handleCopy(event);
    commit(clearRange(values, order, range));
  };

  const handlePaste = (event: React.ClipboardEvent) => {
    if (!range) return;
    const matrix = parseClipboard(event.clipboardData.getData('text/plain'));
    const isSingleValue = matrix.length === 1 && matrix[0].length === 1;
    // A single value pasted while editing goes into the text, as usual
    if (editing && isSingleValue) return;

    event.preventDefault();
    const result = pasteIntoGrid(values, order, columnCount, range, matrix);
    commit(result.values);
    setSkipped(result.skipped);
    select(
      { row: result.range.top, col: result.range.left },
      { row: result.range.bottom, col: result.range.right },
    );
  };

  // -------------------------------------------------------------------------
  // SAVE / CANCEL
  // -------------------------------------------------------------------------

  const handleCancel = () => {
    if (saving) return;
    if (changes.changedCells > 0 && !window.confirm(t('admin.guests.namesGrid.discardConfirm'))) return;
    onClose();
  };

  const handleSave = async () => {
    setSaving(true);
    setSaveError(null);
    setEditing(false);
    try {
      const response = await fetch(endpoint, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ families: changes.families }),
      });
      const data = await response.json();
      if (!data.success) throw new Error(data.error?.message);
      onSaved(data.data.updated_families);
    } catch (error) {
      console.error('Error saving guest names:', error);
      setSaveError(t('admin.guests.namesGrid.saveError'));
      setSaving(false);
    }
  };

  // -------------------------------------------------------------------------
  // RENDER
  // -------------------------------------------------------------------------

  const editor = selection && (
    <input
      ref={inputRef}
      value={values[order[selection.anchor.row]]?.[selection.anchor.col] ?? ''}
      readOnly={saving || selection.anchor.col >= (values[order[selection.anchor.row]]?.length ?? 0)}
      onChange={handleChange}
      onKeyDown={handleKeyDown}
      onCopy={handleCopy}
      onCut={handleCut}
      onPaste={saving ? (e) => e.preventDefault() : handlePaste}
      onBlur={() => setEditing(false)}
      aria-label={
        selection.anchor.col === 0
          ? t('admin.guests.familyName')
          : t('admin.guests.namesGrid.member', { number: selection.anchor.col })
      }
      autoComplete="off"
      spellCheck={false}
      className={`absolute inset-0 w-full border-2 border-blue-600 px-1.5 text-sm outline-none ${
        editing
          ? 'cursor-text bg-white text-gray-900'
          : 'cursor-cell bg-transparent text-transparent caret-transparent selection:bg-transparent selection:text-transparent'
      }`}
    />
  );

  return (
    // Above the floating assistant button (z-50), which would cover the footer
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-gray-500/75 p-2 sm:p-6">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="names-grid-title"
        className="flex h-full w-full max-w-7xl flex-col overflow-hidden rounded-lg bg-white shadow-xl"
      >
        <div className="border-b border-gray-200 px-4 py-3 sm:px-6">
          <h3 id="names-grid-title" className="text-lg font-medium text-gray-900">
            {t('admin.guests.namesGrid.title')}
          </h3>
          <p className="mt-1 text-xs text-gray-500">{t('admin.guests.namesGrid.help')}</p>
        </div>

        {/* Scroll padding keeps the active cell clear of the sticky header and columns */}
        <div ref={gridRef} className="flex-1 scroll-pl-12 scroll-pt-9 overflow-auto sm:scroll-pl-60">
          {loading ? (
            <p className="p-6 text-sm text-gray-500">{t('common.loading')}</p>
          ) : loadFailed ? (
            <div className="p-6">
              <p className="mb-3 text-sm text-red-700">{t('admin.guests.namesGrid.loadError')}</p>
              <button
                type="button"
                onClick={() => setLoadAttempt((attempt) => attempt + 1)}
                className="rounded-md border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50"
              >
                {t('common.buttons.retry')}
              </button>
            </div>
          ) : order.length === 0 ? (
            <p className="p-6 text-sm text-gray-500">{t('admin.guests.namesGrid.empty')}</p>
          ) : (
            <table
              role="grid"
              className="table-fixed border-separate border-spacing-0"
              style={{ width: `${3 + columnCount * 12}rem` }}
            >
              <thead>
                <tr>
                  <th className="sticky left-0 top-0 z-30 w-12 border-b border-r border-gray-300 bg-gray-100">
                    <button
                      type="button"
                      onClick={selectAll}
                      className="block h-9 w-full text-xs text-gray-500 hover:bg-gray-200"
                      title={t('admin.guests.selectAll')}
                      aria-label={t('admin.guests.selectAll')}
                    >
                      ◢
                    </button>
                  </th>
                  {Array.from({ length: columnCount }, (_, col) => {
                    const label =
                      col === 0
                        ? t('admin.guests.familyName')
                        : t('admin.guests.namesGrid.member', { number: col });
                    const selected = !!range && range.top === 0 && range.bottom === lastRow && col >= range.left && col <= range.right;
                    const sorted = sort?.col === col ? sort.direction : null;

                    return (
                      <th
                        key={col}
                        scope="col"
                        aria-sort={sorted === 'asc' ? 'ascending' : sorted === 'desc' ? 'descending' : 'none'}
                        onMouseEnter={() => handleCellMouseEnter({ row: 0, col })}
                        className={`sticky top-0 w-48 border-b border-r border-gray-300 ${col === 0 ? 'z-20 sm:left-12 sm:z-30' : 'z-20'} ${selected ? 'bg-blue-200' : 'bg-gray-100'}`}
                      >
                        <div className="flex h-9 items-stretch">
                          <button
                            type="button"
                            onMouseDown={(e) => {
                              if (e.button !== 0) return;
                              e.preventDefault();
                              dragRef.current = 'columns';
                              selectColumn(col, e.shiftKey);
                            }}
                            // Keyboard activation only: the mouse is handled on mouse down
                            onClick={(e) => { if (e.detail === 0) selectColumn(col, e.shiftKey); }}
                            className="min-w-0 flex-1 select-none truncate px-2 text-left text-xs font-semibold text-gray-700 hover:bg-gray-200"
                          >
                            {label}
                          </button>
                          <button
                            type="button"
                            onClick={() => handleSort(col)}
                            className={`w-8 text-xs hover:bg-gray-200 ${sorted ? 'text-rose-600' : 'text-gray-400'}`}
                            title={t('admin.guests.namesGrid.sortBy', { column: label })}
                            aria-label={t('admin.guests.namesGrid.sortBy', { column: label })}
                          >
                            {sorted === 'asc' ? '▲' : sorted === 'desc' ? '▼' : '↕'}
                          </button>
                        </div>
                      </th>
                    );
                  })}
                </tr>
              </thead>
              <tbody>
                {order.map((familyId, rowIndex) => {
                  const inRange = !!range && rowIndex >= range.top && rowIndex <= range.bottom;
                  const isActiveRow = selection?.anchor.row === rowIndex;
                  return (
                    <GridRow
                      key={familyId}
                      family={familiesById.get(familyId)!}
                      rowIndex={rowIndex}
                      values={values[familyId]}
                      columnCount={columnCount}
                      selectedFrom={inRange ? range.left : -1}
                      selectedTo={inRange ? range.right : -1}
                      activeCol={isActiveRow ? selection.anchor.col : -1}
                      editor={isActiveRow ? editor : null}
                      onCellMouseDown={handleCellMouseDown}
                      onCellMouseEnter={handleCellMouseEnter}
                      onCellDoubleClick={handleCellDoubleClick}
                    />
                  );
                })}
              </tbody>
            </table>
          )}
        </div>

        <div className="flex flex-col gap-3 border-t border-gray-200 bg-gray-50 px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:px-6">
          <div className="text-sm" aria-live="polite">
            <p className="text-gray-600">
              {t('admin.guests.namesGrid.changes', { count: changes.changedCells })}
            </p>
            {changes.emptyCells > 0 && (
              <p className="text-red-700">
                {t('admin.guests.namesGrid.emptyNames', { count: changes.emptyCells })}
              </p>
            )}
            {skipped > 0 && (
              <p className="text-amber-700">
                {t('admin.guests.namesGrid.skipped', { count: skipped })}
              </p>
            )}
            {saveError && <p className="text-red-700">{saveError}</p>}
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={undo}
              disabled={saving || undoStack.length === 0}
              className="rounded-md border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {t('admin.guests.namesGrid.undo')}
            </button>
            <button
              type="button"
              onClick={handleCancel}
              disabled={saving}
              className="rounded-md border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
            >
              {t('common.buttons.cancel')}
            </button>
            <button
              type="button"
              onClick={handleSave}
              disabled={saving || changes.changedCells === 0 || changes.emptyCells > 0}
              className="rounded-md border border-transparent bg-rose-600 px-6 py-2 text-sm font-bold text-white hover:bg-rose-700 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {saving ? t('admin.guests.namesGrid.saving') : t('admin.guests.namesGrid.save')}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
