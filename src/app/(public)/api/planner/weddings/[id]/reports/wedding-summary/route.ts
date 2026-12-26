/**
 * Wedding Summary PDF API — Planner (per-wedding)
 * GET /api/planner/weddings/[id]/reports/wedding-summary
 */

import { NextRequest } from 'next/server';
import { requireRole } from '@/lib/auth/middleware';
import { validatePlannerAccess } from '@/lib/guests/planner-access';
import { weddingSummaryReportHandler } from '@/lib/reports/api-handlers';

// Highest limit available on every Vercel plan
export const maxDuration = 300;

export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireRole('planner');
    const { id: weddingId } = await params;
    const denied = await validatePlannerAccess(user.planner_id!, weddingId);
    if (denied) return denied;
    return await weddingSummaryReportHandler(weddingId, 'planner');
  } catch (error) {
    console.error('Error generating wedding summary:', error);
    return Response.json({ error: 'Failed to generate report' }, { status: 500 });
  }
}
