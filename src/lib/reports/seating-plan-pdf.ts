/**
 * Seating Plan PDF Report Service
 *
 * Fetches full seating layout, tables, assigned guests (including the couple),
 * and planner branding, then renders a catering-ready multi-page PDF:
 *   - Page 1 (landscape): full room seating plan overview
 *   - Pages 2..N (portrait): one page per table with visual diagram + guest/dietary table
 */

import React from 'react';
import { renderToBuffer } from '@react-pdf/renderer';
import { prisma } from '@/lib/db/prisma';
import { resolveLogoDataUri } from '@/lib/pdf/resolve-logo';
import {
  SeatingPlanPDF,
  getSeatingPdfLabels,
  type SeatingPdfTable,
  type SeatingPdfGuest,
} from '@/lib/pdf/seating-plan-pdf';
import type { LayoutElement } from '@/types/models';
import type { ExportResult } from '@/lib/reports/export';

export { getSeatingPdfLabels };

// ─── Sanitization & Logo Helper ──────────────────────────────────────────────

function sanitize(s: string | null | undefined, maxLen = 300): string | null {
  if (!s) return null;
  const cleaned = s
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '')
    .replace(/\uFFFD/g, '')
    .trim();
  return cleaned.slice(0, maxLen) || null;
}

async function resolveLogoForPdf(logoUrl: string | null | undefined): Promise<string | null> {
  const dataUri = await resolveLogoDataUri(logoUrl);
  if (!dataUri) return null;

  // @react-pdf/renderer natively handles PNG and JPEG; convert WebP/GIF/SVG via sharp if needed
  if (dataUri.startsWith('data:image/png;') || dataUri.startsWith('data:image/jpeg;')) {
    return dataUri;
  }

  try {
    const base64 = dataUri.split(',')[1];
    if (!base64) return null;
    const raw = Buffer.from(base64, 'base64');
    const sharp = (await import('sharp')).default;
    const pngBuf = await sharp(raw)
      .resize(600, 600, { fit: 'inside', withoutEnlargement: true })
      .png()
      .toBuffer();
    return `data:image/png;base64,${pngBuf.toString('base64')}`;
  } catch {
    return null;
  }
}

// ─── Main Export Function ────────────────────────────────────────────────────

export async function exportSeatingPlanPdf(
  weddingId: string,
  localeOverride?: string | null,
): Promise<ExportResult> {
  const [wedding, tables] = await Promise.all([
    prisma.wedding.findUnique({
      where: { id: weddingId },
      select: {
        couple_names: true,
        wedding_date: true,
        default_language: true,
        couple_table_id: true,
        layout_elements: true,
        couple_member_1_seat_angle: true,
        couple_member_2_seat_angle: true,
        planner: {
          select: {
            name: true,
            logo_url: true,
          },
        },
      },
    }),
    prisma.table.findMany({
      where: { wedding_id: weddingId },
      orderBy: { number: 'asc' },
      include: {
        assigned_guests: {
          orderBy: { seat_index: 'asc' },
          include: {
            family: {
              select: { id: true, name: true },
            },
          },
        },
      },
    }),
  ]);

  if (!wedding) {
    throw new Error('Wedding not found');
  }

  const language = (localeOverride || wedding.default_language || 'EN').toUpperCase();
  const labels = getSeatingPdfLabels(language);

  // Build synthetic couple members matching getSeatingPlanHandler
  const coupleParts = wedding.couple_names.split(/ & | and | y /i);
  const coupleMembers: SeatingPdfGuest[] = [
    {
      id: 'couple-member-1',
      name: sanitize(coupleParts[0]) || 'Partner 1',
      familyId: 'couple-family',
      familyName: sanitize(wedding.couple_names) || 'Couple',
      type: 'ADULT',
      age: null,
      dietaryRestrictions: null,
      accessibilityNeeds: null,
      seatIndex: 0,
      seatAngle: wedding.couple_member_1_seat_angle,
    },
    {
      id: 'couple-member-2',
      name: sanitize(coupleParts[1]) || 'Partner 2',
      familyId: 'couple-family',
      familyName: sanitize(wedding.couple_names) || 'Couple',
      type: 'ADULT',
      age: null,
      dietaryRestrictions: null,
      accessibilityNeeds: null,
      seatIndex: 1,
      seatAngle: wedding.couple_member_2_seat_angle,
    },
  ];

  const pdfTables: SeatingPdfTable[] = tables.map((table) => {
    const guests: SeatingPdfGuest[] = table.assigned_guests.map((g) => ({
      id: g.id,
      name: sanitize(g.name) || '',
      familyId: g.family.id,
      familyName: sanitize(g.family.name) || '',
      type: g.type,
      age: g.age,
      dietaryRestrictions: sanitize(g.dietary_restrictions),
      accessibilityNeeds: sanitize(g.accessibility_needs),
      seatIndex: g.seat_index,
      seatAngle: g.seat_angle,
    }));

    if (wedding.couple_table_id === table.id) {
      guests.push(...coupleMembers);
      guests.sort((a, b) => (a.seatIndex ?? 0) - (b.seatIndex ?? 0));
    }

    return {
      id: table.id,
      number: table.number,
      name: sanitize(table.name),
      capacity: table.capacity,
      type: table.type,
      color: table.color,
      width: table.width,
      height: table.height,
      x: table.x,
      y: table.y,
      rotation: table.rotation,
      guests,
    };
  });

  const layoutElements = Array.isArray(wedding.layout_elements)
    ? (wedding.layout_elements as unknown as LayoutElement[])
    : [];

  const logoDataUri = await resolveLogoForPdf(wedding.planner?.logo_url);

  const buffer = await renderToBuffer(
    React.createElement(SeatingPlanPDF, {
      tables: pdfTables,
      layoutElements,
      planner: {
        name: sanitize(wedding.planner?.name) || 'Nupci',
        logoUrl: logoDataUri,
      },
      wedding: {
        coupleNames: sanitize(wedding.couple_names),
        weddingDate: wedding.wedding_date?.toISOString() ?? null,
        language,
      },
      labels,
    }) as never,
  );

  const timestamp = new Date().toISOString().split('T')[0];

  return {
    buffer: Buffer.from(buffer),
    filename: `seating-plan-${timestamp}.pdf`,
    mimeType: 'application/pdf',
  };
}
