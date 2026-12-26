/**
 * MCP — Wedding Invoices
 * GET /api/admin/mcp/invoices
 * Auth: Bearer API key (wedding_admin role)
 */

import { NextRequest, NextResponse } from 'next/server';
import { requireApiKeyAuth } from '@/lib/auth/api-key';
import { handleGetWeddingInvoices } from '@/lib/ai/tool-handlers';

export async function GET(request: NextRequest) {
  try {
    const ctx = await requireApiKeyAuth(request, 'wedding_admin');
    if (!ctx.wedding_id) {
      return NextResponse.json({ error: 'No wedding context' }, { status: 403 });
    }

    return NextResponse.json(await handleGetWeddingInvoices({ weddingId: ctx.wedding_id, role: 'wedding_admin' }));
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : '';
    if (msg.includes('UNAUTHORIZED')) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    if (msg.includes('FORBIDDEN')) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    console.error('[MCP] invoices error:', error);
    return NextResponse.json({ error: 'Internal error' }, { status: 500 });
  }
}
