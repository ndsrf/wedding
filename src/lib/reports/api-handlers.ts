/**
 * Shared Report API Handlers
 *
 * Business logic for per-wedding report endpoints.
 * Used by both admin (/api/admin/reports/*) and planner (/api/planner/weddings/[id]/reports/*).
 *
 * Each handler accepts a weddingId and returns a NextResponse.
 * Route files are thin auth-and-dispatch wrappers that call these handlers.
 */

import { NextRequest, NextResponse } from 'next/server';
import * as XLSX from 'xlsx';
import {
  fetchAttendeeList,
  fetchAttendeeColumnDefs,
  exportAttendeeList,
  fetchGuestsPerAdmin,
  exportGuestsPerAdmin,
  fetchSeatingPlan,
  exportSeatingPlan,
  fetchAgeAverage,
  exportAgeAverage,
} from '@/lib/reports/export';
import {
  executeNaturalLanguageQuery,
  executeValidatedSQL,
} from '@/lib/reports/nl-query';
import { fetchRsvpProgress, exportRsvpProgress } from '@/lib/reports/rsvp-progress';
import { exportSeatingPlanPdf } from '@/lib/reports/seating-plan-pdf';
import { exportWeddingSummaryPdf, type WeddingSummaryOptions } from '@/lib/reports/wedding-summary';
import { getLanguageFromRequest } from '@/lib/i18n/server';
import type { ExportFormat } from '@/lib/excel/export';

// ─────────────────────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────────────────────

function fileResponse(buffer: Buffer, mimeType: string, filename: string): NextResponse {
  return new NextResponse(new Uint8Array(buffer), {
    headers: {
      'Content-Type': mimeType,
      'Content-Disposition': `attachment; filename="${filename}"`,
    },
  });
}

function getFormat(req: NextRequest): ExportFormat | 'json' | 'pdf' | null {
  return req.nextUrl.searchParams.get('format') as ExportFormat | 'json' | 'pdf' | null;
}

// ─────────────────────────────────────────────────────────────────────────────
// Standard report handlers
// ─────────────────────────────────────────────────────────────────────────────

export async function attendeesReportHandler(
  req: NextRequest,
  weddingId: string,
): Promise<NextResponse> {
  const format = getFormat(req);
  if (!format || format === 'json') {
    const [data, columns] = await Promise.all([
      fetchAttendeeList(weddingId),
      fetchAttendeeColumnDefs(weddingId),
    ]);
    return NextResponse.json({ columns, data });
  }
  const result = await exportAttendeeList(weddingId, format as ExportFormat);
  return fileResponse(result.buffer, result.mimeType, result.filename);
}

export async function guestsPerAdminReportHandler(
  req: NextRequest,
  weddingId: string,
): Promise<NextResponse> {
  const format = getFormat(req);
  if (!format || format === 'json') {
    const data = await fetchGuestsPerAdmin(weddingId);
    return NextResponse.json(data);
  }
  const result = await exportGuestsPerAdmin(weddingId, format as ExportFormat);
  return fileResponse(result.buffer, result.mimeType, result.filename);
}

export async function seatingPlanReportHandler(
  req: NextRequest,
  weddingId: string,
): Promise<NextResponse> {
  const format = getFormat(req);
  if (format === 'pdf') {
    const locale = req.nextUrl.searchParams.get('locale');
    const result = await exportSeatingPlanPdf(weddingId, locale);
    return fileResponse(result.buffer, result.mimeType, result.filename);
  }
  if (!format || format === 'json') {
    const data = await fetchSeatingPlan(weddingId);
    return NextResponse.json(data);
  }
  const result = await exportSeatingPlan(weddingId, format as ExportFormat);
  return fileResponse(result.buffer, result.mimeType, result.filename);
}

export async function ageAverageReportHandler(
  req: NextRequest,
  weddingId: string,
): Promise<NextResponse> {
  const format = getFormat(req);
  if (!format || format === 'json') {
    const data = await fetchAgeAverage(weddingId);
    return NextResponse.json(data);
  }
  const result = await exportAgeAverage(weddingId, format as ExportFormat);
  return fileResponse(result.buffer, result.mimeType, result.filename);
}

export async function rsvpProgressReportHandler(
  req: NextRequest,
  weddingId: string,
): Promise<NextResponse> {
  const format = getFormat(req);
  if (!format || format === 'json') {
    const data = await fetchRsvpProgress(weddingId);
    return NextResponse.json(data);
  }
  const result = await exportRsvpProgress(weddingId, format as ExportFormat);
  return fileResponse(result.buffer, result.mimeType, result.filename);
}

const STREAM_CHUNK_BYTES = 256 * 1024;

/**
 * PDF with the whole wedding. The body is streamed because Vercel rejects buffered
 * function responses over 4.5 MB, a size that a few attachments easily reach.
 */
export async function weddingSummaryReportHandler(
  weddingId: string,
  audience: WeddingSummaryOptions['audience'],
): Promise<NextResponse> {
  const locale = await getLanguageFromRequest();
  const { bytes, filename } = await exportWeddingSummaryPdf(weddingId, { locale, audience });

  let offset = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (offset >= bytes.length) {
        controller.close();
        return;
      }
      controller.enqueue(bytes.subarray(offset, offset + STREAM_CHUNK_BYTES));
      offset += STREAM_CHUNK_BYTES;
    },
  });
  return new NextResponse(stream, {
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `attachment; filename="${filename}"`,
      'Cache-Control': 'no-store',
    },
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// Natural-language query handler
// ─────────────────────────────────────────────────────────────────────────────

type NLQueryExportFormat = 'json' | 'xlsx' | 'csv';

/**
 * Handles the natural-language query POST endpoint.
 *
 * @param req         The incoming request
 * @param weddingId   Bound as $1 in every generated query
 * @param contextId   Bound as $2 (admin_id or planner_id acting as context)
 */
export async function nlQueryReportHandler(
  req: NextRequest,
  weddingId: string,
  contextId: string,
): Promise<NextResponse> {
  const body = await req.json();
  const { question, sql: providedSql, format = 'json' } = body as {
    question?: string;
    sql?: string;
    format?: NLQueryExportFormat;
  };

  if (!question && !providedSql) {
    return NextResponse.json({ error: 'Either question or sql is required' }, { status: 400 });
  }

  const result = providedSql
    ? await executeValidatedSQL(providedSql, weddingId, contextId)
    : await executeNaturalLanguageQuery(question!, weddingId, contextId);

  if (format === 'json') {
    return NextResponse.json({ data: result.data, sql: result.sql, columns: result.columns });
  }

  // File export
  const rows: (string | number | boolean | null)[][] = [
    result.columns,
    ...result.data.map((row) =>
      result.columns.map((col) => {
        const val = row[col];
        if (val === null || val === undefined) return '';
        if (typeof val === 'bigint') return Number(val);
        if (typeof val === 'object') return JSON.stringify(val);
        return val as string | number | boolean;
      }),
    ),
  ];

  const workbook = XLSX.utils.book_new();
  const worksheet = XLSX.utils.aoa_to_sheet(rows);
  worksheet['!cols'] = result.columns.map((_, colIdx) => {
    const maxLen = Math.max(...rows.map((row) => String(row[colIdx] ?? '').length));
    return { wch: Math.min(Math.max(maxLen + 2, 10), 50) };
  });
  XLSX.utils.book_append_sheet(workbook, worksheet, 'Custom Report');

  const timestamp = new Date().toISOString().split('T')[0];

  if (format === 'csv') {
    const csv = XLSX.utils.sheet_to_csv(worksheet);
    return new NextResponse(Buffer.from(csv, 'utf-8'), {
      headers: {
        'Content-Type': 'text/csv',
        'Content-Disposition': `attachment; filename="custom-report-${timestamp}.csv"`,
      },
    });
  }

  const buffer = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' });
  return new NextResponse(new Uint8Array(buffer), {
    headers: {
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename="custom-report-${timestamp}.xlsx"`,
    },
  });
}
