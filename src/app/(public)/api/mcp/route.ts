/**
 * Unified MCP Tool Dispatcher
 *
 * POST /api/mcp
 * Auth: Bearer API key
 * Body: { tool: string, args?: Record<string, unknown> }
 *
 * Replaces the previous per-tool routes under /api/admin/mcp/* and
 * /api/planner/mcp/*. Tools, their checks and their execution come from the
 * registry shared with NupciBot (src/lib/ai/agent/registry.ts).
 */

import { NextRequest, NextResponse } from 'next/server';
import { validateApiKey } from '@/lib/auth/api-key';
import { executeTool, type ToolExecution } from '@/lib/ai/agent/registry';
import { apiKeyToolContext, withApprovalLink } from '@/lib/ai/mcp-tool-defs';

const STATUS: Partial<Record<ToolExecution['outcome'], number>> = {
  unknown_tool: 404,
  invalid_input: 400,
  forbidden: 403,
  exception: 500,
};

export async function POST(request: NextRequest) {
  // ── Auth ──────────────────────────────────────────────────────────────────
  const authHeader = request.headers.get('Authorization');
  if (!authHeader?.startsWith('Bearer ')) {
    return NextResponse.json({ error: 'Bearer token required' }, { status: 401 });
  }

  const apiKeyCtx = await validateApiKey(authHeader.slice(7));
  if (!apiKeyCtx) {
    return NextResponse.json({ error: 'Invalid or expired API key' }, { status: 401 });
  }

  // ── Parse body ────────────────────────────────────────────────────────────
  let body: { tool?: unknown; args?: unknown } | null;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const { tool, args } = body ?? {};
  if (!tool || typeof tool !== 'string') {
    return NextResponse.json({ error: '"tool" field is required' }, { status: 400 });
  }

  // ── Dispatch ──────────────────────────────────────────────────────────────
  const { outcome, output } = await executeTool(tool, apiKeyToolContext(apiKeyCtx), args);
  if (outcome === 'pending_approval') return NextResponse.json(withApprovalLink(output));
  return NextResponse.json(output, { status: STATUS[outcome] ?? 200 });
}
