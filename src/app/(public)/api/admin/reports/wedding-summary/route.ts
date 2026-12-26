/**
 * Wedding Summary PDF API — Admin
 * GET /api/admin/reports/wedding-summary
 */

import { requireRole } from '@/lib/auth/middleware';
import { weddingSummaryReportHandler } from '@/lib/reports/api-handlers';

// Highest limit available on every Vercel plan
export const maxDuration = 300;

export async function GET() {
  try {
    const user = await requireRole('wedding_admin');
    if (!user.wedding_id) {
      return Response.json({ error: 'No wedding associated with this account' }, { status: 400 });
    }
    return await weddingSummaryReportHandler(user.wedding_id, 'couple');
  } catch (error) {
    console.error('Error generating wedding summary:', error);
    return Response.json({ error: 'Failed to generate report' }, { status: 500 });
  }
}
