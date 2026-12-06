'use client';

import { useState, useRef, useEffect, useMemo, useCallback } from 'react';
import { useTranslations } from 'next-intl';
import type { SeatingPlanData, TableWithGuests } from '@/types/api';
import type { LayoutElement } from '@/types/models';
import html2canvas from 'html2canvas';
import ExcelJS from 'exceljs';
import { BASE_VIEW, getGuestPos, getTableDimensions, resolveSeatAngles, rotatePoint } from '@/lib/seating/geometry';
import { layoutSeatLabels, orientLabel } from '@/lib/seating/labels';
import {
  arrangeSeats,
  clockwiseOrder,
  currentSeatAngles,
  familyBlock,
  familyGroups,
  seatSpacing,
  type ArrangeMode,
} from '@/lib/seating/arrange';

interface SeatingLayoutProps {
  data: SeatingPlanData;
  onUpdate: () => void;
  apiBase?: string;
}

/** Converts a global SVG point to a table's local (unrotated, centered-on-table) coordinates. */
function globalToLocal(table: TableWithGuests, gx: number, gy: number) {
  const rot = ((table.rotation || 0) * Math.PI) / 180;
  const cos = Math.cos(rot), sin = Math.sin(rot);
  const dx = gx - (table.x ?? 0);
  const dy = gy - (table.y ?? 0);
  return { x: dx * cos + dy * sin, y: -dx * sin + dy * cos };
}

const MIN_VIEW_W = 240;

/** How close (screen pixels) a press must be to a guest dot to grab it — about a fingertip. */
const GUEST_GRAB_RADIUS_PX = 24;

/** Is a point (local table coordinates) inside the table shape? */
function insideTable(table: TableWithGuests, lx: number, ly: number) {
  const { type, width, height } = getTableDimensions(table);
  if (type === 'circle') return Math.hypot(lx, ly) < width / 2;
  return Math.abs(lx) <= width / 2 && Math.abs(ly) <= height / 2;
}

/** Local angle (degrees, 0 = right, clockwise) of a global SVG point around a table's centre. */
function localAngle(table: TableWithGuests, gx: number, gy: number) {
  const local = globalToLocal(table, gx, gy);
  return ((Math.atan2(local.y, local.x) * 180) / Math.PI + 360) % 360;
}

/** Where a guest's name (and its leader line, if it moved) goes, relative to the guest's dot in the table's frame. */
interface NameOffset {
  name: { x: number; y: number };
  anchor: 'start' | 'middle' | 'end';
  leader: { x: number; y: number } | null;
}

type GuestDrag = {
  tableId: string;
  grabbedId: string;
  /** Pointer angle when the drag started. */
  startAngle: number;
  /** Every guest's angle when the drag started. */
  angles: Map<string, number>;
  /** Families sitting together when the drag started (worked out on first use). */
  groups?: string[][];
  delta: number;
  moved: boolean;
  alt: boolean;
  shift: boolean;
};

type GuestPreview = { tableId: string; angles: Map<string, number>; blockIds: string[] };

type View = { x: number; y: number; w: number; h: number };

/** Keeps the 3:2 aspect ratio, limits zoom, and keeps the view inside the canvas. */
function clampView(v: View): View {
  const w = Math.min(BASE_VIEW.w, Math.max(MIN_VIEW_W, v.w));
  const h = (w * BASE_VIEW.h) / BASE_VIEW.w;
  return {
    w,
    h,
    x: Math.min(BASE_VIEW.w - w, Math.max(0, v.x)),
    y: Math.min(BASE_VIEW.h - h, Math.max(0, v.y)),
  };
}

/** SVG units per screen pixel plus the letterbox offsets (preserveAspectRatio="meet"). */
function viewMetrics(v: View, rect: DOMRect) {
  const upp = 1 / Math.min(rect.width / v.w, rect.height / v.h);
  return { upp, ox: (rect.width - v.w / upp) / 2, oy: (rect.height - v.h / upp) / 2 };
}

export function SeatingLayout({ data, onUpdate, apiBase = '/api/admin/seating' }: SeatingLayoutProps) {
  const t = useTranslations();
  const [tables, setTables] = useState<TableWithGuests[]>(data.tables);
  const [elements, setElements] = useState<LayoutElement[]>(data.layout_elements || []);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [dragMode, setDragMode] = useState<'none' | 'table' | 'element' | 'draw' | 'text' | 'guest' | 'pan'>('none');
  const guestDragRef = useRef<GuestDrag | null>(null);
  const [guestPreview, setGuestPreview] = useState<GuestPreview | null>(null);
  const [hoveredGuest, setHoveredGuest] = useState<{ tableId: string; guestId: string } | null>(null);
  // Defaults for the drag; holding Alt / Shift flips them while dragging.
  const [moveScope, setMoveScope] = useState<'family' | 'person'>('family');
  const [othersMode, setOthersMode] = useState<ArrangeMode>('nudge');
  const [saveError, setSaveError] = useState(false);
  const [altHeld, setAltHeld] = useState(false);
  const saveQueueRef = useRef<Promise<void>>(Promise.resolve());
  // Name layout per table, reused across re-renders (pointer moves) until its seats or shape change.
  const nameLayoutCacheRef = useRef(new Map<string, { key: string; offsets: Map<string, NameOffset> }>());
  const pendingSavesRef = useRef(0);
  const saveFailedRef = useRef(false);
  const guestsChangedRef = useRef(false);
  const onUpdateRef = useRef(onUpdate);
  onUpdateRef.current = onUpdate;
  const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);
  const altKeyLabel = isMac ? '⌥ Option' : 'Alt';
  // Touch screens have no Alt/Shift: hints talk about the buttons instead.
  const [isTouch, setIsTouch] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia('(pointer: coarse)');
    const update = () => setIsTouch(mq.matches);
    update();
    mq.addEventListener('change', update);
    return () => mq.removeEventListener('change', update);
  }, []);
  const [showNames, setShowNames] = useState(true);
  const [dragStart, setDragStart] = useState<{ x: number; y: number } | null>(null);
  const [currentLine, setCurrentLine] = useState<{ x1: number; y1: number; x2: number; y2: number } | null>(null);
  const [saving, setSaving] = useState(false);
  const svgRef = useRef<SVGSVGElement>(null);
  const canvasContainerRef = useRef<HTMLDivElement>(null);

  const viewBox = BASE_VIEW;
  const [view, setView] = useState<View>(BASE_VIEW);
  const pointersRef = useRef(new Map<number, { x: number; y: number }>());
  const panRef = useRef<{ clientX: number; clientY: number; view0: View } | null>(null);
  const pinchRef = useRef<{ d0: number; view0: View; anchor: { x: number; y: number } } | null>(null);

  // Fresh data from the server: take its guests, but keep table positions/shapes the user hasn't saved yet.
  useEffect(() => {
    setTables(prev => data.tables.map(st => {
      const local = prev.find(t => t.id === st.id);
      return local
        ? { ...st, x: local.x, y: local.y, rotation: local.rotation, color: local.color, width: local.width, height: local.height }
        : st;
    }));
  }, [data.tables]);

  // Guest moves are saved straight away, but the parent's copy of the data isn't refreshed while this
  // tab is open (a refresh would overwrite unsaved table moves). Refresh it when leaving the tab so the
  // other tabs, and this one when it comes back, show the saved seats.
  useEffect(() => () => {
    if (guestsChangedRef.current) void saveQueueRef.current.then(() => onUpdateRef.current());
  }, []);

  const getSvgCoords = (e: React.PointerEvent | PointerEvent) => {
    if (!svgRef.current) return { x: 0, y: 0 };
    const pt = svgRef.current.createSVGPoint();
    pt.x = e.clientX;
    pt.y = e.clientY;
    const transformed = pt.matrixTransform(svgRef.current.getScreenCTM()?.inverse());
    return { x: transformed.x, y: transformed.y };
  };

  // Two-finger pinch/pan: registered in the capture phase so it also sees presses on tables and guests.
  const handlePointerDownCapture = (e: React.PointerEvent) => {
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointersRef.current.size !== 2 || !svgRef.current) return;

    e.stopPropagation();
    // A second finger cancels whatever the first one started
    if (dragMode === 'table' || dragMode === 'element' || dragMode === 'guest' || dragMode === 'pan') setDragMode('none');
    panRef.current = null;
    clearGuestDrag();
    setDragStart(null);
    setCurrentLine(null);

    const [a, b] = Array.from(pointersRef.current.values());
    const rect = svgRef.current.getBoundingClientRect();
    const m = viewMetrics(view, rect);
    const mx = (a.x + b.x) / 2 - rect.left;
    const my = (a.y + b.y) / 2 - rect.top;
    pinchRef.current = {
      d0: Math.hypot(a.x - b.x, a.y - b.y) || 1,
      view0: view,
      anchor: { x: view.x + (mx - m.ox) * m.upp, y: view.y + (my - m.oy) * m.upp },
    };
  };

  const handlePointerCancel = (e: React.PointerEvent) => {
    pointersRef.current.delete(e.pointerId);
    if (pointersRef.current.size < 2) pinchRef.current = null;
    setDragMode('none');
    clearGuestDrag();
    setDragStart(null);
    setCurrentLine(null);
  };

  const zoomBy = (factor: number) => {
    setView(v => clampView({
      w: v.w * factor,
      h: v.h * factor,
      x: v.x + (v.w - v.w * factor) / 2,
      y: v.y + (v.h - v.h * factor) / 2,
    }));
  };

  const handlePointerDown = (e: React.PointerEvent) => {
    // Capture pointer to ensure move/up events continue even if leaving the element
    (e.target as Element).setPointerCapture(e.pointerId);
    
    const coords = getSvgCoords(e);
    
    if (dragMode === 'draw') {
      setCurrentLine({ x1: coords.x, y1: coords.y, x2: coords.x, y2: coords.y });
      return;
    }

    if (dragMode === 'text') {
      const newText: LayoutElement = {
        id: `text-${Date.now()}`,
        type: 'text',
        text: t('admin.seating.layout.textPlaceholder'),
        x: coords.x,
        y: coords.y,
        fontSize: 16,
        color: '#374151'
      };
      setElements([...elements, newText]);
      setSelectedId(newText.id);
      setDragMode('none');
      return;
    }

    // A press near a guest dot grabs that guest if their table is selected, or selects their table
    // if not. Dots are tiny on a phone, so this uses a fingertip-sized radius in screen pixels
    // rather than the dot itself. Presses well inside a table still go to the table.
    if (svgRef.current) {
      const { upp } = viewMetrics(view, svgRef.current.getBoundingClientRect());
      const reach = Math.max(GUEST_GRAB_RADIUS_PX * upp, 10);
      let hit: { table: TableWithGuests; guestId: string; dist: number; inside: boolean } | null = null;
      for (const tb of tables) {
        if (tb.x === null || tb.y === null || tb.assigned_guests.length === 0) continue;
        const local = globalToLocal(tb, coords.x, coords.y);
        const inside = insideTable(tb, local.x, local.y);
        const resolved = resolveSeatAngles(tb, tb.assigned_guests);
        tb.assigned_guests.forEach((g, i) => {
          const { gx, gy } = getGuestPos(tb, { seat_angle: resolved[i] }, i, tb.assigned_guests.length);
          const dist = Math.hypot(local.x - gx, local.y - gy);
          // The selected table wins ties, so its guests stay easy to grab next to another table.
          const score = dist - (tb.id === selectedId ? 0.01 : 0);
          if (dist <= reach && (!inside || dist <= 10) && (!hit || score < hit.dist)) {
            hit = { table: tb, guestId: g.id, dist: score, inside };
          }
        });
      }
      const found = hit as { table: TableWithGuests; guestId: string } | null;
      if (found) {
        if (found.table.id === selectedId) {
          startGuestDrag(e, found.table, found.guestId);
        } else {
          setSelectedId(found.table.id); // dragging becomes available on the next press
        }
        return;
      }
    }

    // Check if clicked a table
    const tableClicked = tables.find(t => {
      const type = t.type || 'circle';
      const width = t.width || (type === 'rectangle' ? 120 : 80);
      const height = t.height || (type === 'rectangle' ? 60 : 80);
      const x = t.x ?? 0;
      const y = t.y ?? 0;
      if (type === 'circle') {
        const dist = Math.sqrt(Math.pow(coords.x - x, 2) + Math.pow(coords.y - y, 2));
        return dist < width/2;
      } else {
        return coords.x >= x - width/2 && coords.x <= x + width/2 && coords.y >= y - height/2 && coords.y <= y + height/2;
      }
    });

    if (tableClicked) {
      setSelectedId(tableClicked.id);
      setDragStart({ x: coords.x - (tableClicked.x || 0), y: coords.y - (tableClicked.y || 0) });
      setDragMode('table');
      return;
    }

    // Check if clicked an element
    const elementClicked = elements.find(el => {
      if (el.type === 'text') {
        return Math.abs(coords.x - (el.x || 0)) < 50 && Math.abs(coords.y - (el.y || 0)) < 15;
      }
      return false; // Line selection is harder
    });

    if (elementClicked) {
      setSelectedId(elementClicked.id);
      setDragStart({ x: coords.x - (elementClicked.x || 0), y: coords.y - (elementClicked.y || 0) });
      setDragMode('element');
      return;
    }

    setSelectedId(null);
    // Empty space: drag to pan the (zoomed) view
    panRef.current = { clientX: e.clientX, clientY: e.clientY, view0: view };
    setDragMode('pan');
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    if (pointersRef.current.has(e.pointerId)) {
      pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    }
    if (pinchRef.current && pointersRef.current.size >= 2 && svgRef.current) {
      const { d0, view0, anchor } = pinchRef.current;
      const [a, b] = Array.from(pointersRef.current.values());
      const scale = d0 / (Math.hypot(a.x - b.x, a.y - b.y) || 1);
      const rect = svgRef.current.getBoundingClientRect();
      const w = Math.min(BASE_VIEW.w, Math.max(MIN_VIEW_W, view0.w * scale));
      const next: View = { x: 0, y: 0, w, h: (w * BASE_VIEW.h) / BASE_VIEW.w };
      const m = viewMetrics(next, rect);
      const mx = (a.x + b.x) / 2 - rect.left;
      const my = (a.y + b.y) / 2 - rect.top;
      // Keep the point that was under the fingers at gesture start under them now (zoom + pan)
      setView(clampView({ ...next, x: anchor.x - (mx - m.ox) * m.upp, y: anchor.y - (my - m.oy) * m.upp }));
      return;
    }
    if (dragMode === 'none') return;
    if (dragMode === 'pan' && panRef.current && svgRef.current) {
      const { clientX, clientY, view0 } = panRef.current;
      const { upp } = viewMetrics(view0, svgRef.current.getBoundingClientRect());
      setView(clampView({ ...view0, x: view0.x - (e.clientX - clientX) * upp, y: view0.y - (e.clientY - clientY) * upp }));
      return;
    }
    const coords = getSvgCoords(e);

    if (dragMode === 'draw' && currentLine) {
      setCurrentLine({ ...currentLine, x2: coords.x, y2: coords.y });
    } else if (dragMode === 'table' && selectedId && dragStart) {
      setTables(tables.map(t => 
        t.id === selectedId ? { ...t, x: coords.x - dragStart.x, y: coords.y - dragStart.y } : t
      ));
    } else if (dragMode === 'element' && selectedId && dragStart) {
      setElements(elements.map(el =>
        el.id === selectedId ? { ...el, x: coords.x - dragStart.x, y: coords.y - dragStart.y } : el
      ));
    } else if (dragMode === 'guest' && guestDragRef.current) {
      const drag = guestDragRef.current;
      const table = tables.find(t => t.id === drag.tableId);
      if (table) {
        trackGuestPointer(drag, table, coords, e);
        updateGuestPreview();
      }
    }
  };

  const handlePointerUp = async (e: React.PointerEvent) => {
    pointersRef.current.delete(e.pointerId);
    if (pinchRef.current) {
      if (pointersRef.current.size < 2) pinchRef.current = null;
      return;
    }
    try { (e.target as Element).releasePointerCapture(e.pointerId); } catch { /* already released */ }

    if (dragMode === 'guest') {
      const drag = guestDragRef.current;
      const table = drag && tables.find(t => t.id === drag.tableId);
      if (drag && table) {
        // Use the release point itself: the preview state may not have caught up with the last move yet.
        trackGuestPointer(drag, table, getSvgCoords(e), e);
      }
      const final = drag && table && drag.moved ? computeGuestPreview(drag, table) : null;
      if (drag && table && final) {
        const order = clockwiseOrder(final.angles);
        const newGuests = order
          .map(id => table.assigned_guests.find(g => g.id === id))
          .filter((g): g is TableWithGuests['assigned_guests'][number] => !!g)
          .map(g => ({ ...g, seat_angle: final.angles.get(g.id) ?? null }));
        setTables(tables.map(t => t.id === table.id ? { ...t, assigned_guests: newGuests } : t));
        queueGuestSave(table.id, newGuests);
      }
      // Reset drag state synchronously (don't wait for the save) so the preview stops following the mouse
      clearGuestDrag();
      setDragMode('none');
      setDragStart(null);
      return;
    }

    if (dragMode === 'draw' && currentLine) {
      const newLine: LayoutElement = {
        id: `line-${Date.now()}`,
        type: 'line',
        x1: currentLine.x1,
        y1: currentLine.y1,
        x2: currentLine.x2,
        y2: currentLine.y2,
        color: '#9CA3AF',
        size: 2
      };
      setElements([...elements, newLine]);
      setCurrentLine(null);
    }
    if (dragMode !== 'draw' && dragMode !== 'text') {
      setDragMode('none');
    }
    setDragStart(null);
    panRef.current = null;
  };

  const deleteSelected = () => {
    if (!selectedId) return;
    setElements(elements.filter(el => el.id !== selectedId));
    // If it's a table, we just "unplace" it by setting x,y to null
    setTables(tables.map(t => t.id === selectedId ? { ...t, x: null, y: null } : t));
    setSelectedId(null);
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      await saveQueueRef.current; // let pending guest moves land first, so the refresh below includes them
      const response = await fetch(`${apiBase}/layout`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          layout_elements: elements,
          tables: tables.map(t => ({
            id: t.id,
            x: t.x,
            y: t.y,
            rotation: t.rotation,
            color: t.color,
            width: t.width,
            height: t.height
          }))
        })
      });
      if (response.ok) {
        onUpdate();
      }
    } catch (error) {
      console.error('Error saving layout:', error);
    } finally {
      setSaving(false);
    }
  };

  const handleExport = async () => {
    if (!canvasContainerRef.current) return;

    try {
      const canvas = await html2canvas(canvasContainerRef.current);
      const imgData = canvas.toDataURL('image/png');

      const workbook = new ExcelJS.Workbook();
      
      // Sheet 1: Layout Image
      const sheet1 = workbook.addWorksheet('Layout');
      const imageId = workbook.addImage({
        base64: imgData,
        extension: 'png',
      });
      sheet1.addImage(imageId, {
        tl: { col: 1, row: 1 },
        ext: { width: canvas.width / 2, height: canvas.height / 2 }
      });

      // Sheet 2: Guest List
      const sheet2 = workbook.addWorksheet('Guests per Table');
      sheet2.columns = [
        { header: t('admin.seating.config.tableName'), key: 'tableName', width: 20 },
        { header: 'Guest Name', key: 'guestName', width: 30 },
        { header: 'Family', key: 'familyName', width: 30 },
        { header: 'Dietary', key: 'dietary', width: 30 },
      ];

      tables.forEach(table => {
        table.assigned_guests.forEach(guest => {
          sheet2.addRow({
            tableName: table.name || `${t('admin.seating.config.tableNumber')} ${table.number}`,
            guestName: guest.name,
            familyName: guest.family_name,
            dietary: guest.dietary_restrictions || ''
          });
        });
      });

      const buffer = await workbook.xlsx.writeBuffer();
      const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
      const url = window.URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `seating-layout-${new Date().toISOString().split('T')[0]}.xlsx`;
      anchor.click();
      window.URL.revokeObjectURL(url);
    } catch (error) {
      console.error('Error exporting to Excel:', error);
    }
  };

  const selectedTable = useMemo(() => 
    tables.find(t => t.id === selectedId),
    [tables, selectedId]
  );

  const selectedElement = useMemo(() => 
    elements.find(el => el.id === selectedId),
    [elements, selectedId]
  );

  // Persists a table's current guest order (seat_index) and custom angles (seat_angle) to the API.
  const saveGuestOrder = async (tableId: string, guests: TableWithGuests['assigned_guests']) => {
    try {
      const response = await fetch(apiBase, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          assignments: guests.map((g, i) => ({
            guest_id: g.id,
            table_id: tableId,
            seat_index: i,
            seat_angle: g.seat_angle ?? null
          }))
        })
      });
      const result = await response.json().catch(() => null);
      return response.ok && result?.success !== false;
    } catch (error) {
      console.error('Error updating guest positions:', error);
      return false;
    }
  };

  // Saves one at a time, in order, so a quick second move can't be overwritten by an earlier, slower save.
  // If any save fails, the error stays up until dismissed, and once the queue is empty the table is
  // reloaded so the screen shows what is actually stored (later saves may still have gone through).
  const queueGuestSave = (tableId: string, guests: TableWithGuests['assigned_guests']) => {
    guestsChangedRef.current = true;
    pendingSavesRef.current += 1;
    saveQueueRef.current = saveQueueRef.current.then(async () => {
      const ok = await saveGuestOrder(tableId, guests);
      if (!ok) {
        saveFailedRef.current = true;
        setSaveError(true);
      }
      pendingSavesRef.current -= 1;
      if (pendingSavesRef.current === 0 && saveFailedRef.current) {
        saveFailedRef.current = false;
        onUpdateRef.current();
      }
    });
  };

  const clearGuestDrag = () => {
    guestDragRef.current = null;
    setGuestPreview(null);
  };

  // Pointer position -> how far (degrees) the grabbed guest has been dragged round the table.
  const trackGuestPointer = (
    drag: GuestDrag,
    table: TableWithGuests,
    coords: { x: number; y: number },
    e: { altKey: boolean; shiftKey: boolean },
  ) => {
    const d = localAngle(table, coords.x, coords.y) - drag.startAngle;
    drag.delta = ((d % 360) + 540) % 360 - 180;
    if (Math.abs(drag.delta) > 1) drag.moved = true;
    drag.alt = e.altKey;
    drag.shift = e.shiftKey;
  };

  // Where everyone at the table goes for the current drag, Alt/Shift state and toggles.
  const computeGuestPreview = useCallback((drag: GuestDrag, table: TableWithGuests): GuestPreview => {
    const guests = table.assigned_guests;
    const scope = (moveScope === 'person') !== drag.alt ? 'person' : 'family';
    const mode: ArrangeMode = (othersMode === 'spread') !== drag.shift ? 'spread' : 'nudge';
    const blockIds = scope === 'person' ? [drag.grabbedId] : familyBlock(table, guests, drag.angles, drag.grabbedId);
    // Moving families: the other families move as whole units too, so a family is never split by
    // dropping another one between its members. Moving one person: everyone moves individually.
    if (scope === 'family' && !drag.groups) drag.groups = familyGroups(table, guests, drag.angles);
    const angles = drag.moved
      ? arrangeSeats({
          table,
          angles: drag.angles,
          blockIds,
          anchorId: drag.grabbedId,
          delta: drag.delta,
          mode,
          minDistance: seatSpacing(table, guests.length),
          groups: scope === 'family' ? drag.groups : undefined,
        })
      : drag.angles;
    return { tableId: table.id, angles, blockIds };
  }, [moveScope, othersMode]);

  const updateGuestPreview = useCallback(() => {
    const drag = guestDragRef.current;
    const table = drag && tables.find(t => t.id === drag.tableId);
    if (drag && table) setGuestPreview(computeGuestPreview(drag, table));
  }, [tables, computeGuestPreview]);

  // Track Alt outside drags too, so the hover highlight shows who an Alt-drag would move.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Alt') setAltHeld(e.type === 'keydown'); };
    const onBlur = () => setAltHeld(false);
    window.addEventListener('keydown', onKey);
    window.addEventListener('keyup', onKey);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('keyup', onKey);
      window.removeEventListener('blur', onBlur);
    };
  }, []);

  // Alt / Shift pressed or released mid-drag take effect without waiting for the mouse to move.
  useEffect(() => {
    if (dragMode !== 'guest') return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Alt' && e.key !== 'Shift') return;
      if (e.key === 'Alt') e.preventDefault(); // stop the browser menu bar from grabbing focus
      const drag = guestDragRef.current;
      if (!drag) return;
      drag.alt = e.altKey;
      drag.shift = e.shiftKey;
      updateGuestPreview();
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('keyup', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('keyup', onKey);
    };
  }, [dragMode, updateGuestPreview]);

  const startGuestDrag = (e: React.PointerEvent, table: TableWithGuests, guestId: string) => {
    const coords = getSvgCoords(e);
    guestDragRef.current = {
      tableId: table.id,
      grabbedId: guestId,
      startAngle: localAngle(table, coords.x, coords.y),
      angles: currentSeatAngles(table, table.assigned_guests),
      delta: 0,
      moved: false,
      alt: e.altKey,
      shift: e.shiftKey,
    };
    setDragMode('guest');
    updateGuestPreview();
  };

  const moveGuest = (tableId: string, guestId: string, direction: 'up' | 'down') => {
    const table = tables.find(t => t.id === tableId);
    if (!table) return;

    const guests = [...table.assigned_guests];
    const index = guests.findIndex(g => g.id === guestId);
    const other = direction === 'up' ? index - 1 : index + 1;
    if (index === -1 || other < 0 || other >= guests.length) return;

    // With custom positions, swapping places means swapping angles; otherwise swapping order is enough.
    if (guests.some(g => g.seat_angle != null)) {
      const angles = currentSeatAngles(table, guests);
      const a = angles.get(guests[index].id)!;
      angles.set(guests[index].id, angles.get(guests[other].id)!);
      angles.set(guests[other].id, a);
      guests.forEach((g, i) => { guests[i] = { ...g, seat_angle: angles.get(g.id) ?? null }; });
    }
    [guests[index], guests[other]] = [guests[other], guests[index]];

    setTables(tables.map(t => t.id === tableId ? { ...t, assigned_guests: guests } : t));
    queueGuestSave(tableId, guests);
  };

  // Clears custom seat_angle for every guest at a table, returning them to the automatic evenly-spaced arrangement.
  const resetTableGuestPositions = (tableId: string) => {
    const table = tables.find(t => t.id === tableId);
    if (!table) return;

    const guests = table.assigned_guests.map(g => ({ ...g, seat_angle: null }));
    setTables(tables.map(t => t.id === tableId ? { ...t, assigned_guests: guests } : t));
    queueGuestSave(tableId, guests);
  };

  // Family highlighted under the mouse, so it's clear who moves together.
  const hoveredBlock = useMemo(() => {
    if (!hoveredGuest || guestPreview) return new Set<string>();
    const table = tables.find(t => t.id === hoveredGuest.tableId);
    if (!table || (moveScope === 'person') !== altHeld) return new Set([hoveredGuest.guestId]);
    const angles = currentSeatAngles(table, table.assigned_guests);
    return new Set(familyBlock(table, table.assigned_guests, angles, hoveredGuest.guestId));
  }, [hoveredGuest, guestPreview, tables, moveScope, altHeld]);

  // "Who moves" and "what the others do" buttons; shown in the sidebar and, on small screens, on the canvas.
  const renderMoveToggles = () => (
    <>
      <div className="grid grid-cols-2 gap-1" role="group" aria-label={t('admin.seating.layout.moveGuests.title')}>
        {(['family', 'person'] as const).map(scope => (
          <button
            key={scope}
            onClick={() => setMoveScope(scope)}
            aria-pressed={moveScope === scope}
            className={`px-2 py-1 rounded text-xs font-medium border ${moveScope === scope ? 'bg-purple-600 text-white border-purple-600' : 'bg-white text-gray-700 border-gray-300 hover:bg-gray-50'}`}
          >
            {t(`admin.seating.layout.moveGuests.${scope}`)}
          </button>
        ))}
      </div>
      <div className="grid grid-cols-2 gap-1" role="group" aria-label={t('admin.seating.layout.moveGuests.othersTitle')}>
        {(['nudge', 'spread'] as const).map(mode => (
          <button
            key={mode}
            onClick={() => setOthersMode(mode)}
            aria-pressed={othersMode === mode}
            className={`px-2 py-1 rounded text-xs font-medium border ${othersMode === mode ? 'bg-purple-600 text-white border-purple-600' : 'bg-white text-gray-700 border-gray-300 hover:bg-gray-50'}`}
          >
            {t(`admin.seating.layout.moveGuests.${mode}`)}
          </button>
        ))}
      </div>
    </>
  );

  const keyHints = () => (
    <>
      <kbd className="px-1 rounded border border-gray-300 bg-white font-sans">{altKeyLabel}</kbd>{' '}
      {t(moveScope === 'family' ? 'admin.seating.layout.moveGuests.altPerson' : 'admin.seating.layout.moveGuests.altFamily')}
      {' • '}
      <kbd className="px-1 rounded border border-gray-300 bg-white font-sans">⇧ Shift</kbd>{' '}
      {t(othersMode === 'nudge' ? 'admin.seating.layout.moveGuests.shiftSpread' : 'admin.seating.layout.moveGuests.shiftNudge')}
    </>
  );

  const renderTable = (table: TableWithGuests) => {
    const isSelected = selectedId === table.id;
    const x = table.x ?? 0;
    const y = table.y ?? 0;
    const type = table.type || 'circle';
    
    // Size logic
    const width = table.width || (type === 'rectangle' ? 120 : 80);
    const height = table.height || (type === 'rectangle' ? 60 : 80);
    const color = table.color || '#ffffff';

    const guests = table.assigned_guests;
    const guestCount = guests.length;
    // Guests without a saved angle at an arranged table go in its widest gap (see resolveSeatAngles).
    const resolvedAngles = resolveSeatAngles(table, guests);
    const rotation = table.rotation || 0;
    const preview = guestPreview?.tableId === table.id ? guestPreview : null;
    const positions = guests.map((g, i) => {
      const previewAngle = preview?.angles.get(g.id);
      return getGuestPos(
        table,
        { seat_angle: previewAngle !== undefined ? previewAngle : resolvedAngles[i] },
        i,
        guestCount,
      );
    });
    // Names are horizontal on screen, so overlaps are resolved in the screen's frame (rotated table)
    // with the same rules as the PDF. While guests are being dragged, names keep the places worked
    // out before the drag (relative to their dots), so they don't flicker; they settle on drop.
    const layoutKey = JSON.stringify([type, width, height, rotation, guests.map((g, i) => [g.id, g.name, resolvedAngles[i]])]);
    const cachedNames = nameLayoutCacheRef.current.get(table.id);
    const nameOffsets = showNames && cachedNames?.key === layoutKey ? cachedNames.offsets : new Map<string, NameOffset>();
    if (showNames && cachedNames?.key !== layoutKey) {
      const toLocal = (q: { x: number; y: number }, dot: { x: number; y: number }) =>
        rotatePoint(q.x - dot.x, q.y - dot.y, -rotation);
      const items = guests.map((g, i) => {
        const p = getGuestPos(table, { seat_angle: resolvedAngles[i] }, i, guestCount);
        const dot = rotatePoint(p.gx, p.gy, rotation);
        const label = rotatePoint(p.tx, p.ty, rotation);
        // The table's own frame decides the text direction unless the table is turned.
        const oriented = rotation % 360 === 0 ? { label, anchor: p.textAnchor } : orientLabel(dot, label);
        return { id: g.id, text: g.name, dot, label: oriented.label, anchor: oriented.anchor };
      });
      const placed = layoutSeatLabels(items, { fontSize: 10, dotRadius: 8 });
      for (const it of items) {
        const pl = placed.get(it.id)!;
        nameOffsets.set(it.id, {
          name: toLocal(pl, it.dot),
          anchor: pl.anchor,
          leader: pl.leader ? toLocal(pl.leader, it.dot) : null,
        });
      }
      nameLayoutCacheRef.current.set(table.id, { key: layoutKey, offsets: nameOffsets });
    }
    // Each guest's layer moves with its dot: neighbours slide out of the way, the guests being
    // dragged follow the pointer directly.
    const guestLayer = (g: (typeof guests)[number], i: number) => {
      const { gx, gy } = positions[i];
      const inBlock = !!preview?.blockIds.includes(g.id);
      return {
        transform: `translate(${gx}, ${gy})`,
        style: { transform: `translate(${gx}px, ${gy}px)`, transition: inBlock ? 'none' : 'transform 150ms ease-out' },
      };
    };

    return (
      <g key={table.id} transform={`translate(${x}, ${y}) rotate(${table.rotation || 0})`}>
        {type === 'circle' ? (
          <circle 
            r={width/2} 
            fill={color} 
            stroke={isSelected ? '#8B5CF6' : '#D1D5DB'} 
            strokeWidth={isSelected ? 3 : 2}
            className="cursor-move shadow-sm"
          />
        ) : (
          <rect 
            x={-width/2} 
            y={-height/2} 
            width={width} 
            height={height} 
            fill={color} 
            stroke={isSelected ? '#8B5CF6' : '#D1D5DB'} 
            strokeWidth={isSelected ? 3 : 2}
            className="cursor-move shadow-sm"
            rx={4}
          />
        )}
        <text 
          textAnchor="middle" 
          dy=".3em" 
          className="select-none font-bold text-sm pointer-events-none"
          fill="#1F2937"
          stroke="white"
          strokeWidth="3"
          paintOrder="stroke"
        >
          {table.name || table.number}
        </text>
        
        {/* Guests: leader lines underneath, then dots, then names on top (with a halo) */}
        {guests.map((g, i) => {
          const leader = nameOffsets.get(g.id)?.leader;
          return leader ? (
            <g key={`leader-${g.id}`} {...guestLayer(g, i)} className="pointer-events-none">
              <line x1={0} y1={0} x2={leader.x} y2={leader.y} stroke="#9CA3AF" strokeWidth={0.75} />
            </g>
          ) : null;
        })}
        {guests.map((g, i) => {
          const canDrag = isSelected;
          const inBlock = !!preview?.blockIds.includes(g.id);
          const highlighted = inBlock || hoveredBlock.has(g.id);

          return (
            <g
              key={g.id}
              className={canDrag ? 'cursor-move' : 'cursor-pointer'}
              {...guestLayer(g, i)}
              onPointerEnter={() => { if (canDrag) setHoveredGuest({ tableId: table.id, guestId: g.id }); }}
              onPointerLeave={() => setHoveredGuest(h => (h?.guestId === g.id ? null : h))}
              onPointerDown={(e) => {
                e.stopPropagation();
                if (!canDrag) {
                  // Select the table first; dragging becomes available on the next press.
                  setSelectedId(table.id);
                  return;
                }
                (e.target as Element).setPointerCapture(e.pointerId);
                startGuestDrag(e, table, g.id);
              }}
            >
              {highlighted && <circle r={12} fill="none" stroke="#4F46E5" strokeWidth={2} strokeOpacity={0.5} />}
              <circle r={8} fill={inBlock ? '#4F46E5' : '#8B5CF6'} />
            </g>
          );
        })}
        {guests.map((g, i) => {
          const off = nameOffsets.get(g.id);
          if (!off) return null;
          return (
            <g key={`name-${g.id}`} {...guestLayer(g, i)} className="pointer-events-none select-none">
              <text
                x={off.name.x} y={off.name.y}
                fontSize="10"
                textAnchor={off.anchor}
                className="fill-gray-600"
                stroke="white"
                strokeWidth={3}
                strokeLinejoin="round"
                paintOrder="stroke"
                transform={`rotate(${-rotation}, ${off.name.x}, ${off.name.y})`}
              >
                {g.name}
              </text>
            </g>
          );
        })}
      </g>
    );
  };

  // Phones: canvas first at a fixed height, sidebar flows below it. Desktop: sidebar beside an 800px canvas.
  return (
    <div className="flex flex-col lg:flex-row gap-6 lg:h-[800px]">
      {/* Sidebar */}
      <div className="w-full lg:w-64 flex flex-col gap-4 lg:overflow-y-auto lg:pr-2">
        <div className="flex flex-col gap-2">
          <button
            onClick={handleSave}
            disabled={saving}
            className="w-full py-2 bg-purple-600 text-white rounded-md font-medium hover:bg-purple-700 disabled:opacity-50"
          >
            {saving ? t('common.loading') : t('admin.seating.layout.canvasActions.save')}
          </button>
          <button
            onClick={handleExport}
            className="w-full py-2 bg-green-600 text-white rounded-md font-medium hover:bg-green-700"
          >
            {t('admin.seating.layout.canvasActions.export')}
          </button>
        </div>

        <div className="bg-white p-4 rounded-lg shadow-sm border border-gray-200">
          <h4 className="font-bold text-gray-900 mb-2">{t('admin.seating.layout.unplacedTables')}</h4>
          <div className="flex flex-wrap gap-2">
            {tables.filter(t => t.x === null).map(table => (
              <button
                key={table.id}
                onClick={() => {
                  setTables(tables.map(t => t.id === table.id ? { ...t, x: viewBox.w/2, y: viewBox.h/2 } : t));
                  setSelectedId(table.id);
                }}
                className="px-3 py-1 bg-purple-100 text-purple-700 rounded-full text-sm hover:bg-purple-200 transition-colors"
              >
                {table.name || table.number}
              </button>
            ))}
          </div>
        </div>

        <div className="bg-white p-4 rounded-lg shadow-sm border border-gray-200">
          <h4 className="font-bold text-gray-900 mb-3">{t('admin.seating.layout.canvasActions.title' as never) || 'Tools'}</h4>
          <div className="grid grid-cols-2 gap-2">
            <button
              onClick={() => setDragMode(dragMode === 'draw' ? 'none' : 'draw')}
              className={`px-3 py-2 rounded-md text-sm font-medium border ${dragMode === 'draw' ? 'bg-purple-600 text-white border-purple-600' : 'bg-white text-gray-700 border-gray-300 hover:bg-gray-50'}`}
            >
              {t('admin.seating.layout.canvasActions.drawLine')}
            </button>
            <button
              onClick={() => setDragMode(dragMode === 'text' ? 'none' : 'text')}
              className={`px-3 py-2 rounded-md text-sm font-medium border ${dragMode === 'text' ? 'bg-purple-600 text-white border-purple-600' : 'bg-white text-gray-700 border-gray-300 hover:bg-gray-50'}`}
            >
              {t('admin.seating.layout.canvasActions.addText')}
            </button>
            <button
              onClick={deleteSelected}
              disabled={!selectedId}
              className="px-3 py-2 bg-white text-red-600 border border-red-200 rounded-md text-sm font-medium hover:bg-red-50 disabled:opacity-50"
            >
              {t('admin.seating.layout.canvasActions.delete')}
            </button>
            <button
              onClick={() => { if(confirm(t('admin.seating.layout.canvasActions.clear' as never) || 'Clear all?')) setElements([]); }}
              className="px-3 py-2 bg-white text-gray-700 border border-gray-300 rounded-md text-sm font-medium hover:bg-gray-50"
            >
              {t('admin.seating.layout.canvasActions.clear')}
            </button>
          </div>
          <div className="mt-4 flex items-center">
            <input
              type="checkbox"
              id="showNames"
              checked={showNames}
              onChange={(e) => setShowNames(e.target.checked)}
              className="h-4 w-4 text-purple-600 focus:ring-purple-500 border-gray-300 rounded"
            />
            <label htmlFor="showNames" className="ml-2 block text-sm text-gray-900 cursor-pointer">
              {t('admin.seating.layout.showNames' as never) || 'Show Guest Names'}
            </label>
          </div>
        </div>

        {selectedTable && (
          <div className="bg-white p-4 rounded-lg shadow-sm border border-gray-200">
            <div className="flex justify-between items-start mb-2">
              <div>
                <h4 className="font-bold text-gray-900">{selectedTable.name || selectedTable.number}</h4>
                <p className="text-xs text-gray-500">{selectedTable.assigned_guests.length} / {selectedTable.capacity} guests</p>
              </div>
              <button
                onClick={() => {
                  setTables(tables.map(t => t.id === selectedTable.id ? { ...t, rotation: ((t.rotation || 0) + 90) % 360 } : t));
                }}
                className="p-1.5 bg-gray-100 hover:bg-gray-200 text-gray-600 rounded-md transition-colors"
                title={t('admin.seating.layout.canvasActions.rotate' as never) || 'Rotate 90°'}
              >
                <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
                </svg>
              </button>
            </div>

            <div className="grid grid-cols-2 gap-3 mb-4 p-2 bg-gray-50 rounded-md">
              <div className="flex flex-col gap-1">
                <label className="text-[10px] uppercase text-gray-500 font-bold">Color</label>
                <input 
                  type="color" 
                  value={selectedTable.color || '#ffffff'} 
                  onChange={(e) => setTables(tables.map(t => t.id === selectedTable.id ? { ...t, color: e.target.value } : t))}
                  className="w-full h-8 p-0 border-none bg-transparent cursor-pointer"
                />
              </div>
              <div className="flex flex-col gap-1">
                <label className="text-[10px] uppercase text-gray-500 font-bold">Size (W/H)</label>
                <div className="flex gap-1">
                  <input 
                    type="number" 
                    value={selectedTable.width || 80} 
                    onChange={(e) => setTables(tables.map(t => t.id === selectedTable.id ? { ...t, width: parseInt(e.target.value) } : t))}
                    className="w-full px-1 py-1 text-xs border border-gray-300 rounded"
                    placeholder="W"
                  />
                  <input 
                    type="number" 
                    value={selectedTable.height || 80} 
                    onChange={(e) => setTables(tables.map(t => t.id === selectedTable.id ? { ...t, height: parseInt(e.target.value) } : t))}
                    className="w-full px-1 py-1 text-xs border border-gray-300 rounded"
                    placeholder="H"
                  />
                </div>
              </div>
            </div>

            <div className="flex items-center justify-between mb-2">
              <label className="text-[10px] uppercase text-gray-500 font-bold">
                {t('admin.seating.layout.guestSeats' as never) || 'Guest Seats'}
              </label>
              <button
                onClick={() => resetTableGuestPositions(selectedTable.id)}
                className="flex items-center gap-1 text-[11px] font-medium text-purple-600 hover:text-purple-800"
                title={t('admin.seating.layout.canvasActions.resetGuestPositions' as never) || 'Reset to automatic arrangement'}
              >
                <svg className="h-3.5 w-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" /></svg>
                {t('admin.seating.layout.canvasActions.reset' as never) || 'Reset'}
              </button>
            </div>

            {/* How dragging works: shown on screen so nobody has to discover Alt / Shift by accident */}
            <div className="mb-3 p-2 bg-purple-50 rounded-md border border-purple-100 space-y-2">
              <div className="text-[10px] uppercase text-gray-500 font-bold">{t('admin.seating.layout.moveGuests.title')}</div>
              {renderMoveToggles()}
              {isTouch ? (
                <p className="text-[11px] text-gray-600">{t('admin.seating.layout.moveGuests.hintTouch')}</p>
              ) : (
              <ul className="text-[11px] text-gray-600 space-y-1">
                <li>
                  <kbd className="px-1 rounded border border-gray-300 bg-white font-sans">{altKeyLabel}</kbd>{' '}
                  {t(moveScope === 'family' ? 'admin.seating.layout.moveGuests.altPerson' : 'admin.seating.layout.moveGuests.altFamily')}
                </li>
                <li>
                  <kbd className="px-1 rounded border border-gray-300 bg-white font-sans">⇧ Shift</kbd>{' '}
                  {t(othersMode === 'nudge' ? 'admin.seating.layout.moveGuests.shiftSpread' : 'admin.seating.layout.moveGuests.shiftNudge')}
                </li>
                <li className="text-gray-500">{t('admin.seating.layout.moveGuests.altNote', { alt: altKeyLabel })}</li>
              </ul>
              )}
            </div>

            <div className="space-y-2">
              {selectedTable.assigned_guests.map((guest, idx) => (
                <div key={guest.id} className="flex items-center justify-between text-sm p-1 hover:bg-gray-50 rounded">
                  <span className="truncate flex-1" title={guest.name}>{guest.name}</span>
                  <div className="flex gap-1">
                    <button 
                      onClick={() => moveGuest(selectedTable.id, guest.id, 'up')}
                      disabled={idx === 0}
                      className="p-1 hover:text-purple-600 disabled:opacity-30"
                    >
                      <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 15l7-7 7 7" /></svg>
                    </button>
                    <button 
                      onClick={() => moveGuest(selectedTable.id, guest.id, 'down')}
                      disabled={idx === selectedTable.assigned_guests.length - 1}
                      className="p-1 hover:text-purple-600 disabled:opacity-30"
                    >
                      <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" /></svg>
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {selectedElement && (
          <div className="bg-white p-4 rounded-lg shadow-sm border border-gray-200">
            <h4 className="font-bold text-gray-900 mb-3 uppercase text-[10px] tracking-wider border-b pb-1">
              {selectedElement.type === 'text' ? 'Text Properties' : 'Line Properties'}
            </h4>
            <div className="grid grid-cols-2 gap-3">
              <div className="flex flex-col gap-1">
                <label className="text-[10px] uppercase text-gray-500 font-bold">Color</label>
                <input 
                  type="color" 
                  value={selectedElement.color || (selectedElement.type === 'text' ? '#374151' : '#9CA3AF')} 
                  onChange={(e) => setElements(elements.map(el => el.id === selectedElement.id ? { ...el, color: e.target.value } : el))}
                  className="w-full h-8 p-0 border-none bg-transparent cursor-pointer"
                />
              </div>
              <div className="flex flex-col gap-1">
                <label className="text-[10px] uppercase text-gray-500 font-bold">
                  {selectedElement.type === 'text' ? 'Font Size' : 'Thickness'}
                </label>
                <input 
                  type="number" 
                  value={selectedElement.type === 'text' ? (selectedElement.fontSize || 16) : (selectedElement.size || 2)} 
                  onChange={(e) => {
                    const val = parseInt(e.target.value);
                    setElements(elements.map(el => 
                      el.id === selectedElement.id ? 
                        (el.type === 'text' ? { ...el, fontSize: val } : { ...el, size: val }) : 
                        el
                    ));
                  }}
                  className="w-full px-2 py-1 text-xs border border-gray-300 rounded"
                />
              </div>
            </div>
          </div>
        )}

      </div>

      {/* Canvas Area */}
      <div 
        ref={canvasContainerRef}
        className="order-first lg:order-none h-[70vh] min-h-[360px] lg:h-auto lg:min-h-0 lg:flex-1 bg-white border border-gray-200 rounded-lg shadow-inner overflow-hidden relative cursor-crosshair bg-grid-slate-100"
        style={{ backgroundImage: 'radial-gradient(#e5e7eb 1px, transparent 1px)', backgroundSize: '20px 20px' }}
      >
        <svg
          ref={svgRef}
          viewBox={`${view.x} ${view.y} ${view.w} ${view.h}`}
          className="w-full h-full touch-none"
          onPointerDownCapture={handlePointerDownCapture}
          onPointerDown={handlePointerDown}
          onPointerCancel={handlePointerCancel}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerLeave={(e) => { if (dragMode !== 'guest') handlePointerUp(e); }}
        >
          {/* Elements (Lines, Text) */}
          {elements.map(el => (
            <g key={el.id}>
              {el.type === 'line' ? (
                <line 
                  x1={el.x1} y1={el.y1} x2={el.x2} y2={el.y2} 
                  stroke={el.color || '#9CA3AF'} 
                  strokeWidth={el.size || 2} 
                  className={selectedId === el.id ? 'stroke-purple-600' : ''}
                  onClick={(e) => { e.stopPropagation(); setSelectedId(el.id); }}
                />
              ) : (
                <text
                  x={el.x} y={el.y}
                  fill={el.color || '#374151'}
                  fontSize={el.fontSize || 16}
                  className={`cursor-pointer select-none ${selectedId === el.id ? 'fill-purple-600 font-bold' : ''}`}
                  onClick={(e) => { e.stopPropagation(); setSelectedId(el.id); }}
                  onDoubleClick={() => {
                    const newText = prompt('Enter text:', el.text);
                    if (newText !== null) {
                      setElements(elements.map(item => item.id === el.id ? { ...item, text: newText } : item));
                    }
                  }}
                >
                  {el.text}
                </text>
              )}
            </g>
          ))}

          {/* Current drawing line */}
          {currentLine && (
            <line 
              x1={currentLine.x1} y1={currentLine.y1} x2={currentLine.x2} y2={currentLine.y2} 
              stroke="#8B5CF6" strokeWidth={2} strokeDasharray="5,5" 
            />
          )}

          {/* Tables */}
          {tables.filter(t => t.x !== null && t.y !== null).map(renderTable)}
        </svg>

        {/* Zoom controls (two-finger pinch also works on touch screens) */}
        <div className="absolute top-3 right-3 flex flex-col gap-1">
          <button onClick={() => zoomBy(0.8)} className="h-9 w-9 rounded border border-gray-300 bg-white/90 text-lg font-bold text-gray-700 hover:bg-gray-50" aria-label="Zoom in">+</button>
          <button onClick={() => zoomBy(1.25)} className="h-9 w-9 rounded border border-gray-300 bg-white/90 text-lg font-bold text-gray-700 hover:bg-gray-50" aria-label="Zoom out">−</button>
          <button onClick={() => setView(BASE_VIEW)} className="h-9 w-9 rounded border border-gray-300 bg-white/90 text-xs font-bold text-gray-700 hover:bg-gray-50" aria-label="Reset zoom">1:1</button>
        </div>

        {/* Top-left, beside the zoom buttons: on small screens the move buttons (the sidebar is far
            away, and the bottom corner is taken by the site's chat button), then any save error. */}
        <div className="absolute top-3 left-3 right-16 sm:right-auto sm:w-72 flex flex-col gap-2">
          {selectedTable && (
            <div className="lg:hidden bg-white/95 p-1.5 rounded border border-gray-200 shadow-sm flex flex-col gap-1.5">
              {renderMoveToggles()}
            </div>
          )}
          {saveError && (
            <div role="alert" className="flex items-start gap-2 bg-red-50 border border-red-200 text-red-700 text-xs p-2 rounded">
              <span className="flex-1">{t('admin.seating.layout.moveGuests.saveError')}</span>
              <button onClick={() => setSaveError(false)} className="font-bold" aria-label={t('common.buttons.close')}>×</button>
            </div>
          )}
        </div>

        <div className="absolute bottom-3 left-3 right-3 sm:left-auto flex flex-col items-stretch sm:items-end gap-2 pointer-events-none">
          {/* Legend / Tooltips */}
          <div className="bg-white/90 backdrop-blur-sm p-2 rounded border border-gray-200 text-xs text-gray-600">
            {guestPreview ? (
              <>
                <span className="font-medium text-gray-800">
                  {t('admin.seating.layout.moveGuests.moving', {
                    names: guestPreview.blockIds
                      .map(id => tables.find(tb => tb.id === guestPreview.tableId)?.assigned_guests.find(g => g.id === id)?.name)
                      .filter(Boolean)
                      .join(', '),
                  })}
                </span>
                {!isTouch && <>{' • '}{keyHints()}</>}
              </>
            ) : selectedTable ? (
              isTouch ? (
                t('admin.seating.layout.moveGuests.hintTouch')
              ) : (
                <>
                  {t(moveScope === 'family' ? 'admin.seating.layout.moveGuests.hintFamily' : 'admin.seating.layout.moveGuests.hintPerson')}
                  {' • '}
                  {keyHints()}
                </>
              )
            ) : (
              t(isTouch ? 'admin.seating.layout.moveGuests.hintNoTableTouch' : 'admin.seating.layout.moveGuests.hintNoTable')
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
