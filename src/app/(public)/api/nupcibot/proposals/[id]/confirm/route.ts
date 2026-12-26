/** POST /api/nupcibot/proposals/[id]/confirm */

import { NextRequest } from 'next/server';
import { decide } from '../../http';

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  return decide(request, (await params).id, 'confirm');
}
