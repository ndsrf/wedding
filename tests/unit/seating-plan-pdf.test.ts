import React from 'react';

jest.mock('@react-pdf/renderer', () => {
  const mk = (name: string) =>
    function MockPdfComponent(props: Record<string, unknown>) {
      return React.createElement(name, props);
    };
  return {
    Document: mk('Document'),
    Page: mk('Page'),
    Text: mk('Text'),
    View: mk('View'),
    Image: mk('Image'),
    Svg: mk('Svg'),
    Circle: mk('Circle'),
    Line: mk('Line'),
    Polygon: mk('Polygon'),
    G: mk('G'),
    StyleSheet: {
      create: <T,>(s: T): T => s,
    },
  };
});

import {
  getPerimeterPoint,
  getGuestPos,
  rotatePoint,
  clockwiseAngleFromTop,
} from '@/lib/seating/geometry';
import {
  SeatingPlanPDF,
  assignFamilyColors,
  computeOrderedTableGuests,
  getSeatingPdfLabels,
  FAMILY_PALETTE,
  type SeatingPdfTable,
} from '@/lib/pdf/seating-plan-pdf';

describe('Seating Geometry Helpers', () => {
  it('computes perimeter points for circles and rectangles', () => {
    const circlePt = getPerimeterPoint({ type: 'circle', width: 80, height: 80 }, 0, 10);
    expect(circlePt.x).toBeCloseTo(50, 4);
    expect(circlePt.y).toBeCloseTo(0, 4);

    const rectPt = getPerimeterPoint({ type: 'rectangle', width: 120, height: 60 }, 90, 12);
    expect(rectPt.x).toBeCloseTo(0, 4);
    expect(rectPt.y).toBeCloseTo(42, 4);
  });

  it('rotates points clockwise in SVG coordinates', () => {
    const rotated = rotatePoint(10, 0, 90);
    expect(rotated.x).toBeCloseTo(0, 4);
    expect(rotated.y).toBeCloseTo(10, 4);
  });

  it('computes clockwise angle from 12 o-clock', () => {
    expect(clockwiseAngleFromTop(0, -10)).toBeCloseTo(0, 4);
    expect(clockwiseAngleFromTop(10, 0)).toBeCloseTo(90, 4);
    expect(clockwiseAngleFromTop(0, 10)).toBeCloseTo(180, 4);
    expect(clockwiseAngleFromTop(-10, 0)).toBeCloseTo(270, 4);
  });

  it('uses custom seat_angle when provided', () => {
    const pos = getGuestPos({ type: 'circle', width: 80 }, { seat_angle: 180 }, 0, 4);
    expect(pos.gx).toBeLessThan(0);
    expect(pos.textAnchor).toBe('end');
  });
});

describe('Seating Plan PDF Helpers', () => {
  it('assigns distinct colors per family and reuses colors for members of the same family', () => {
    const map = assignFamilyColors([
      { id: '1', name: 'Alice', familyId: 'fam-a', familyName: 'Smith', type: 'ADULT' },
      { id: '2', name: 'Bob', familyId: 'fam-a', familyName: 'Smith', type: 'ADULT' },
      { id: '3', name: 'Clara', familyId: 'fam-b', familyName: 'Jones', type: 'ADULT' },
    ]);

    expect(map.get('fam-a')).toEqual(FAMILY_PALETTE[0]);
    expect(map.get('fam-b')).toEqual(FAMILY_PALETTE[1]);
    expect(map.size).toBe(2);
  });

  it('orders table guests clockwise starting from 12 o-clock', () => {
    const table: SeatingPdfTable = {
      id: 't1',
      number: 1,
      name: 'Head Table',
      capacity: 4,
      type: 'circle',
      width: 80,
      height: 80,
      rotation: 0,
      guests: [
        { id: 'g-bottom', name: 'Bottom', familyId: 'f1', familyName: 'F1', type: 'ADULT', seatAngle: 90 },
        { id: 'g-top', name: 'Top', familyId: 'f1', familyName: 'F1', type: 'ADULT', seatAngle: 270 },
        { id: 'g-right', name: 'Right', familyId: 'f2', familyName: 'F2', type: 'ADULT', seatAngle: 0 },
        { id: 'g-left', name: 'Left', familyId: 'f2', familyName: 'F2', type: 'ADULT', seatAngle: 180 },
      ],
    };

    const ordered = computeOrderedTableGuests(table);
    expect(ordered.map((o) => o.guest.id)).toEqual(['g-top', 'g-right', 'g-bottom', 'g-left']);
    expect(ordered.map((o) => o.seatNumber)).toEqual([1, 2, 3, 4]);
  });

  it('returns localized labels for supported languages with EN fallback', () => {
    expect(getSeatingPdfLabels('ES').reportTitle).toBe('Plano de Mesas');
    expect(getSeatingPdfLabels('EN').reportTitle).toBe('Seating Plan');
    expect(getSeatingPdfLabels('FR').reportTitle).toBe('Plan de Table');
    expect(getSeatingPdfLabels('IT').reportTitle).toBe('Disposizione Tavoli');
    expect(getSeatingPdfLabels('DE').reportTitle).toBe('Sitzplan');
    expect(getSeatingPdfLabels('UNKNOWN').reportTitle).toBe('Seating Plan');
  });

  it('builds a Document with 1 cover page + 1 tables-only page + 1 page per table', () => {
    const tables: SeatingPdfTable[] = [
      {
        id: 't1',
        number: 1,
        name: 'Head Table',
        capacity: 4,
        type: 'rectangle',
        x: 300,
        y: 200,
        guests: [
          { id: 'g1', name: 'Ana', familyId: 'f1', familyName: 'Couple', type: 'ADULT', dietaryRestrictions: 'Gluten-free' },
          { id: 'g2', name: 'Carlos', familyId: 'f1', familyName: 'Couple', type: 'ADULT' },
        ],
      },
      {
        id: 't2',
        number: 2,
        name: null,
        capacity: 8,
        type: 'circle',
        x: 600,
        y: 300,
        guests: [],
      },
    ];

    const doc = SeatingPlanPDF({
      tables,
      layoutElements: [],
      planner: { name: 'Studio Bodas', logoUrl: null },
      wedding: { coupleNames: 'Ana & Carlos', weddingDate: '2026-09-12T12:00:00.000Z', language: 'EN' },
      labels: getSeatingPdfLabels('EN'),
    });

    const children = React.Children.toArray(
      (doc.props as { children: React.ReactNode }).children,
    );
    // 1 cover page + 1 tables-only page + 2 table pages = 4 pages
    expect(children).toHaveLength(4);
  });
});
