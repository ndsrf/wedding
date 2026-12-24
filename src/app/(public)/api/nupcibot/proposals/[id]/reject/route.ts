/** POST /api/nupcibot/proposals/[id]/reject */

import { NextRequest } from 'next/server';
import { decide } from '../../http';

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  return decide(request, (await params).id, 'reject');
}
