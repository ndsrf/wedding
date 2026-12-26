/** GET /api/nupcibot/proposals/[id] — one proposal. Never decides anything. */

import { NextRequest } from 'next/server';
import { z } from 'zod';
import { getProposal } from '@/lib/ai/proposals/service';
import { API_ERROR_CODES } from '@/types/api';
import { toCardData } from '../card';
import { fail, reply, withDecider } from '../http';

export const dynamic = 'force-dynamic';

export function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  return withDecider(request, async (decider, language) => {
    const { id } = await params;
    const proposal = z.uuid().safeParse(id).success ? await getProposal(decider, id) : null;
    if (!proposal) return fail(404, API_ERROR_CODES.NOT_FOUND, 'Not found');
    return reply(200, { success: true, data: { proposal: toCardData(proposal, language) } });
  });
}
