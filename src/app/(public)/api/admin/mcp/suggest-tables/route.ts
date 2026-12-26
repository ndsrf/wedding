/**
 * MCP — Suggest Tables for a Family
 * GET /api/admin/mcp/suggest-tables?familyName=Smith&topN=3
 * Auth: Bearer API key (wedding_admin role)
 */

import { NextRequest, NextResponse } from 'next/server';
import { requireApiKeyAuth } from '@/lib/auth/api-key';
import { handleSuggestTablesForFamily } from '@/lib/ai/tool-handlers';

export async function GET(request: NextRequest) {
  try {
    const ctx = await requireApiKeyAuth(request, 'wedding_admin');
    if (!ctx.wedding_id) {
      return NextResponse.json({ error: 'No wedding context' }, { status: 403 });
    }

    const { searchParams } = new URL(request.url);
    const familyName = searchParams.get('familyName');
    const topN = parseInt(searchParams.get('topN') || '3', 10) || 3;

    if (!familyName) return NextResponse.json({ error: 'familyName query param is required' }, { status: 400 });

    const result = await handleSuggestTablesForFamily(
      { weddingId: ctx.wedding_id, role: 'wedding_admin' },
      { familyName, topN },
    );
    if ('error' in result) {
      const status = result.error?.startsWith('No family found') ? 404 : 400;
      return NextResponse.json(result, { status });
    }
    return NextResponse.json(result);
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : '';
    if (msg.includes('UNAUTHORIZED')) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    if (msg.includes('FORBIDDEN')) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    console.error('[MCP] suggest-tables error:', error);
    return NextResponse.json({ error: 'Internal error' }, { status: 500 });
  }
}
