/**
 * Wedding Admin - Guest Names API Route
 *
 * GET   /api/admin/guests/names  — All families with their member names
 * PATCH /api/admin/guests/names  — Rename families and members in bulk
 *
 * Thin auth-and-dispatch wrapper. Business logic lives in
 * src/lib/guests/api-handlers.ts
 */

import { NextRequest, NextResponse } from 'next/server';
import { requireRole } from '@/lib/auth/middleware';
import type { APIResponse } from '@/types/api';
import { API_ERROR_CODES } from '@/types/api';
import {
  listGuestNamesHandler,
  updateGuestNamesHandler,
  handleGuestApiError,
} from '@/lib/guests/api-handlers';

const missingWeddingId = (): NextResponse => {
  const body: APIResponse = { success: false, error: { code: API_ERROR_CODES.FORBIDDEN, message: 'Wedding ID not found in session' } };
  return NextResponse.json(body, { status: 403 });
};

export async function GET() {
  try {
    const user = await requireRole('wedding_admin');
    if (!user.wedding_id) return missingWeddingId();
    return listGuestNamesHandler(user.wedding_id);
  } catch (error) {
    return handleGuestApiError(error, { operation: 'fetch guest names' });
  }
}

export async function PATCH(request: NextRequest) {
  try {
    const user = await requireRole('wedding_admin');
    if (!user.wedding_id) return missingWeddingId();
    const body = await request.json();
    return updateGuestNamesHandler(user.wedding_id, body, user.id);
  } catch (error) {
    return handleGuestApiError(error, { operation: 'update guest names' });
  }
}
