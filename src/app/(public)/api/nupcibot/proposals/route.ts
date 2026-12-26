/** GET /api/nupcibot/proposals?conversationId=<uuid> — the caller's pending proposals. */

import { NextRequest } from 'next/server';
import { z } from 'zod';
import { listPendingProposals } from '@/lib/ai/proposals/service';
import { API_ERROR_CODES } from '@/types/api';
import { toCardData } from './card';
import { fail, reply, withDecider } from './http';

export const dynamic = 'force-dynamic';

export function GET(request: NextRequest) {
  return withDecider(request, async (decider, language) => {
    const conversationId = z.uuid().safeParse(request.nextUrl.searchParams.get('conversationId'));
    if (!conversationId.success) {
      return fail(400, API_ERROR_CODES.VALIDATION_ERROR, 'conversationId must be a UUID');
    }
    const proposals = await listPendingProposals(decider, { conversationId: conversationId.data });
    return reply(200, { success: true, data: { proposals: proposals.map((p) => toCardData(p, language)) } });
  });
}
