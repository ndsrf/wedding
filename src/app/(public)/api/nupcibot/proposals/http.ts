/**
 * Shared by the proposal routes. The middleware does not cover /api/nupcibot,
 * so authentication and the cross-site check happen here.
 */

import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { getCurrentUser } from '@/lib/auth/middleware';
import { errorClass } from '@/lib/ai/agent/tracing';
import { confirmProposal, rejectProposal } from '@/lib/ai/proposals/service';
import { localizeDecision } from '@/lib/ai/proposals/localize';
import type { DecisionResult, ProposalDecider } from '@/lib/ai/proposals/types';
import { API_ERROR_CODES, type APIResponse } from '@/types/api';
import { webDecider } from './decider';

export function reply<T>(status: number, body: APIResponse<T>) {
  return NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
}

export function fail(status: number, code: string, message: string) {
  return reply(status, { success: false, error: { code, message } });
}

export async function withDecider(
  request: NextRequest,
  handle: (decider: ProposalDecider, language: string) => Promise<NextResponse>,
): Promise<NextResponse> {
  try {
    const user = await getCurrentUser();
    if (!user) return fail(401, API_ERROR_CODES.UNAUTHORIZED, 'Authentication required');
    const decider = await webDecider(user);
    if (!decider) return fail(403, API_ERROR_CODES.FORBIDDEN, 'Planner or wedding admin role required');
    const language = request.nextUrl.searchParams.get('language') || user.preferred_language || 'EN';
    return await handle(decider, language);
  } catch (error) {
    console.error('[NUPCIBOT] Proposal request failed:', errorClass(error));
    return fail(500, API_ERROR_CODES.INTERNAL_ERROR, 'Request failed');
  }
}

/** HTTP status of a decision, given what the caller asked for. */
function statusFor(result: DecisionResult, action: 'confirm' | 'reject'): number {
  switch (result.status) {
    case 'executed':
      return action === 'confirm' ? 200 : 409;
    case 'rejected':
      return action === 'reject' ? 200 : 409;
    case 'not_found':
      return 404;
    case 'failed':
      return 500;
    default:
      return 409;
  }
}

export async function decide(request: NextRequest, id: string, action: 'confirm' | 'reject') {
  // The session cookie is SameSite=Lax, which still lets sibling subdomains
  // post. A JSON content type forces a CORS preflight, which is never granted.
  if (!request.headers.get('content-type')?.toLowerCase().startsWith('application/json')) {
    return fail(415, API_ERROR_CODES.VALIDATION_ERROR, 'Content-Type must be application/json');
  }
  return withDecider(request, async (decider, language) => {
    if (!z.uuid().safeParse(id).success) return fail(404, API_ERROR_CODES.NOT_FOUND, 'Not found');
    const result = await (action === 'confirm' ? confirmProposal : rejectProposal)(decider, id);
    const message = localizeDecision(result, language);
    const status = statusFor(result, action);
    if (result.status === 'not_found') return fail(status, API_ERROR_CODES.NOT_FOUND, message);

    const data = { proposalId: id, status: result.status, message };
    return status === 200
      ? reply(status, { success: true, data })
      : reply(status, { success: false, data, error: { code: result.status.toUpperCase(), message } });
  });
}
