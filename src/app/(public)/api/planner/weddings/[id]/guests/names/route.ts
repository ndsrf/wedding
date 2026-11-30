/**
 * Wedding Planner - Guest Names API Route
 *
 * GET   /api/planner/weddings/:id/guests/names  — All families with their member names
 * PATCH /api/planner/weddings/:id/guests/names  — Rename families and members in bulk
 *
 * Thin auth-and-dispatch wrapper. Business logic lives in
 * src/lib/guests/api-handlers.ts
 */

import { NextRequest, NextResponse } from 'next/server';
import { requireRole } from '@/lib/auth/middleware';
import type { APIResponse } from '@/types/api';
import { API_ERROR_CODES } from '@/types/api';
import { validatePlannerAccess } from '@/lib/guests/planner-access';
import {
  listGuestNamesHandler,
  updateGuestNamesHandler,
  handleGuestApiError,
} from '@/lib/guests/api-handlers';

interface RouteParams {
  params: Promise<{ id: string }>;
}

const missingPlannerId = (): NextResponse => {
  const body: APIResponse = { success: false, error: { code: API_ERROR_CODES.FORBIDDEN, message: 'Planner ID not found in session' } };
  return NextResponse.json(body, { status: 403 });
};

export async function GET(_request: NextRequest, context: RouteParams) {
  try {
    const user = await requireRole('planner');
    if (!user.planner_id) return missingPlannerId();
    const { id: weddingId } = await context.params;
    const denied = await validatePlannerAccess(user.planner_id, weddingId);
    if (denied) return denied;
    return listGuestNamesHandler(weddingId);
  } catch (error) {
    return handleGuestApiError(error, { operation: 'fetch guest names' });
  }
}

export async function PATCH(request: NextRequest, context: RouteParams) {
  try {
    const user = await requireRole('planner');
    if (!user.planner_id) return missingPlannerId();
    const { id: weddingId } = await context.params;
    const denied = await validatePlannerAccess(user.planner_id, weddingId);
    if (denied) return denied;
    const body = await request.json();
    return updateGuestNamesHandler(weddingId, body, user.id);
  } catch (error) {
    return handleGuestApiError(error, { operation: 'update guest names' });
  }
}
