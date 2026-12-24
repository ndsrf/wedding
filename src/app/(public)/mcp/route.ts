/**
 * Remote MCP Server — /mcp
 *
 * Implements the MCP SSE transport (compatible with Claude Desktop):
 *
 *   GET  /mcp                    — open SSE stream; server sends an "endpoint" event
 *                                  with the URL the client should POST messages to
 *   POST /mcp?sessionId=<id>     — receive a JSON-RPC 2.0 message for an active session;
 *                                  responses are pushed back over the SSE stream
 *   POST /mcp                    — stateless mode (no SSE); useful for curl testing
 *   GET  /mcp (no SSE Accept)    — diagnostic JSON (key info + usage)
 *
 * Auth: Authorization: Bearer <npci_api_key> on every request.
 *
 * This module keeps sessions in a process-level Map, which works correctly
 * on a persistent Node.js server. Each session is cleaned up when the SSE
 * connection is closed by the client.
 */

import { NextRequest, NextResponse } from 'next/server';
import { validateApiKey, type ApiKeyContext } from '@/lib/auth/api-key';
import { executeTool } from '@/lib/ai/agent/registry';
import { errorClass } from '@/lib/ai/agent/tracing';
import { apiKeyToolContext, getToolDefs, withApprovalLink } from '@/lib/ai/mcp-tool-defs';

// ── Types ─────────────────────────────────────────────────────────────────────

interface JsonRpcRequest {
  jsonrpc: '2.0';
  id?: string | number | null;
  method: string;
  params?: unknown;
}

// ── Session store (process-level, persistent Node.js server only) ─────────────

interface Session {
  controller: ReadableStreamDefaultController<Uint8Array>;
  apiKey: string;
  pingInterval: ReturnType<typeof setInterval>;
}

const sessions = new Map<string, Session>();

function sseChunk(event: string, data: string): Uint8Array {
  return new TextEncoder().encode(`event: ${event}\ndata: ${data}\n\n`);
}

function ssePing(): Uint8Array {
  return new TextEncoder().encode(': ping\n\n');
}

// ── MCP constants ─────────────────────────────────────────────────────────────

const PROTOCOL_VERSION = '2024-11-05';
const SERVER_INFO = { name: 'nupci', version: '1.0.0' };

const ERR = {
  PARSE: -32700,
  NOT_FOUND: -32601,
  INVALID_PARAMS: -32602,
  INTERNAL: -32603,
  UNAUTHORIZED: -32001,
};

// ── Platform docs ─────────────────────────────────────────────────────────────

const PLATFORM_DOCS_URI = 'platform://docs';

const PLATFORM_DOCS = `
# Nupci Wedding Management Platform — Quick Reference

## Roles
- **Wedding Admin (Couple)**: manages guests, RSVPs, seating, checklist, providers, and payments for their specific wedding.
- **Wedding Planner**: manages multiple weddings, CRM, quotes, contracts, invoices, and templates.

## Guest Management
Guests are organised as Families (a unit may have multiple members). Each member has a name, type (adult/child/infant), age, and RSVP status. Families have a preferred channel (WhatsApp, Email, SMS) and language (EN, ES, FR, IT, DE).

## RSVP Workflow
1. Planner/admin sends an invitation with a magic link.
2. Guest opens the link (no account needed) and confirms/declines attendance per member.
3. Optionally answers dietary, transport, and custom questions.

## Seating
Tables are numbered with fixed capacity. suggest_tables_for_family ranks by: enough free seats → most shared-admin guests → closest average age.

## Checklist & Reminders
Due dates can be absolute (YYYY-MM-DD) or relative (WEDDING_DATE±days).

## Changes that need approval
RSVP, seating and payment changes are only proposed. The result has an approvalUrl: show it to the user, who signs in and approves or rejects the change there within 15 minutes.

## Invoices & Providers
Invoices link to the wedding via quotes or contracts. Providers can be assigned with agreed amounts and payment tracking.
`.trim();

// ── JSON-RPC dispatcher ───────────────────────────────────────────────────────

async function dispatch(method: string, params: unknown, ctx: ApiKeyContext): Promise<unknown> {
  switch (method) {
    case 'initialize':
      return {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: { tools: {}, resources: {} },
        serverInfo: SERVER_INFO,
      };

    case 'ping':
      return {};

    case 'tools/list':
      return { tools: getToolDefs(ctx) };

    case 'tools/call': {
      const { name, arguments: toolArgs } = (params ?? {}) as { name?: unknown; arguments?: unknown };
      if (!name || typeof name !== 'string') throw { code: ERR.INVALID_PARAMS, message: 'tools/call requires params.name' };
      const { outcome, output } = await executeTool(name, apiKeyToolContext(ctx), toolArgs);
      if (outcome === 'ok' || outcome === 'pending_approval' || outcome === 'tool_error') {
        const result = outcome === 'pending_approval' ? withApprovalLink(output) : output;
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
          ...(outcome === 'tool_error' && { isError: true }),
        };
      }
      return { content: [{ type: 'text', text: (output as { error: string }).error }], isError: true };
    }

    case 'resources/list':
      return {
        resources: [{
          uri: PLATFORM_DOCS_URI,
          name: 'Nupci Platform Documentation',
          description: 'Quick reference for platform features and workflows.',
          mimeType: 'text/markdown',
        }],
      };

    case 'resources/read': {
      const { uri } = (params ?? {}) as { uri?: string };
      if (uri !== PLATFORM_DOCS_URI) throw { code: ERR.INVALID_PARAMS, message: `Unknown resource: ${uri}` };
      return { contents: [{ uri: PLATFORM_DOCS_URI, mimeType: 'text/markdown', text: PLATFORM_DOCS }] };
    }

    default:
      throw { code: ERR.NOT_FOUND, message: `Method not found: ${method}` };
  }
}

// ── Auth helper ───────────────────────────────────────────────────────────────

function readApiKey(request: NextRequest): string | null {
  // Accept key from Authorization header OR ?api_key= query param
  const auth = request.headers.get('Authorization');
  return auth?.startsWith('Bearer ')
    ? auth.slice(7)
    : new URL(request.url).searchParams.get('api_key');
}

async function authenticate(rawKey: string | null): Promise<ApiKeyContext | null> {
  if (!rawKey) return null;
  return validateApiKey(rawKey);
}

// ── GET — SSE stream or diagnostic ───────────────────────────────────────────

export async function GET(request: NextRequest) {
  const apiKey = readApiKey(request);
  const ctx = await authenticate(apiKey);
  const accept = request.headers.get('Accept') ?? '';

  if (!apiKey || !ctx) {
    if (accept.includes('text/event-stream')) {
      return new NextResponse('Unauthorized', { status: 401 });
    }
    return NextResponse.json({ error: 'Authorization: Bearer <api_key> required' }, { status: 401 });
  }

  // SSE connection (Claude Desktop, other SSE-capable clients)
  if (accept.includes('text/event-stream')) {
    const sessionId = crypto.randomUUID();
    // Include the raw key in the POST URL so Claude Desktop doesn't need
    // to re-send an Authorization header on subsequent POST requests.
    const rawKey = new URL(request.url).searchParams.get('api_key') ?? '';
    const postUrl = rawKey
      ? `/mcp?sessionId=${sessionId}&api_key=${encodeURIComponent(rawKey)}`
      : `/mcp?sessionId=${sessionId}`;

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const pingInterval = setInterval(() => {
          try {
            controller.enqueue(ssePing());
          } catch {
            clearInterval(pingInterval);
          }
        }, 25_000);

        sessions.set(sessionId, { controller, apiKey, pingInterval });

        // Send the endpoint URL — client will POST messages here
        controller.enqueue(sseChunk('endpoint', JSON.stringify(postUrl)));
      },
      cancel() {
        const session = sessions.get(sessionId);
        if (session) clearInterval(session.pingInterval);
        sessions.delete(sessionId);
      },
    });

    return new Response(stream, {
      headers: {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache, no-transform',
        'Connection': 'keep-alive',
        'X-Accel-Buffering': 'no',
        'Access-Control-Allow-Origin': '*',
      },
    });
  }

  // Diagnostic JSON (plain curl, browser)
  return NextResponse.json({
    server: SERVER_INFO,
    protocol: PROTOCOL_VERSION,
    role: ctx.role,
    transport: 'SSE — connect with Accept: text/event-stream, then POST JSON-RPC 2.0 to the returned endpoint URL.',
    example: {
      step1: `curl -N -H "Authorization: Bearer <key>" -H "Accept: text/event-stream" https://your-domain.com/mcp`,
      step2: `curl -X POST "https://your-domain.com/mcp?sessionId=<id from step1>" -H "Authorization: Bearer <key>" -H "Content-Type: application/json" -d '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}'`,
      stateless: `curl -X POST https://your-domain.com/mcp -H "Authorization: Bearer <key>" -H "Content-Type: application/json" -d '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}'`,
    },
  });
}

// ── POST — receive JSON-RPC message ──────────────────────────────────────────

export async function POST(request: NextRequest): Promise<NextResponse> {
  let body: JsonRpcRequest;
  try {
    body = await request.json() as JsonRpcRequest;
  } catch {
    return NextResponse.json(
      { jsonrpc: '2.0', id: null, error: { code: ERR.PARSE, message: 'Parse error' } },
      { status: 400 },
    );
  }

  // Notifications have no id — nothing to respond to
  if (!('id' in body) || body.id === undefined) {
    return new NextResponse(null, { status: 202 });
  }

  const id = body.id ?? null;

  // ── SSE session mode ────────────────────────────────────────────────────────
  // The session id stands in for the key, which is checked again on every
  // message: a stream can stay open long after the key expired or was deleted.
  const sessionId = new URL(request.url).searchParams.get('sessionId');
  if (sessionId) {
    const session = sessions.get(sessionId);
    if (!session) {
      return NextResponse.json(
        { error: 'Session not found or expired. Reconnect via GET /mcp with Accept: text/event-stream.' },
        { status: 400 },
      );
    }

    const sessionCtx = await authenticate(session.apiKey);
    if (!sessionCtx) {
      return NextResponse.json({ error: 'Invalid or expired API key' }, { status: 401 });
    }

    // Dispatch and push response over the SSE stream
    try {
      const result = await dispatch(body.method, body.params, sessionCtx);
      const message = JSON.stringify({ jsonrpc: '2.0', id, result });
      session.controller.enqueue(sseChunk('message', message));
    } catch (err: unknown) {
      const isRpcError = typeof err === 'object' && err !== null && 'code' in err && 'message' in err;
      const code = isRpcError ? Number((err as { code: number }).code) : ERR.INTERNAL;
      const message = isRpcError ? String((err as { message: string }).message) : 'Internal error';
      session.controller.enqueue(sseChunk('message', JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } })));
    }

    return new NextResponse(null, { status: 202 });
  }

  // ── Stateless mode (curl testing, simple clients) ───────────────────────────
  const ctx = await authenticate(readApiKey(request));
  if (!ctx) {
    return NextResponse.json(
      { jsonrpc: '2.0', id, error: { code: ERR.UNAUTHORIZED, message: 'Authorization: Bearer <api_key> required' } },
      { status: 401 },
    );
  }
  try {
    const result = await dispatch(body.method, body.params, ctx);
    return NextResponse.json(
      { jsonrpc: '2.0', id, result },
      { headers: { 'Access-Control-Allow-Origin': '*' } },
    );
  } catch (err: unknown) {
    const isRpcError = typeof err === 'object' && err !== null && 'code' in err && 'message' in err;
    const code = isRpcError ? Number((err as { code: number }).code) : ERR.INTERNAL;
    const message = isRpcError ? String((err as { message: string }).message) : 'Internal error';
    if (!isRpcError) console.error(`[MCP] dispatch error: ${errorClass(err)}`);
    return NextResponse.json({ jsonrpc: '2.0', id, error: { code, message } });
  }
}

export async function OPTIONS() {
  return new NextResponse(null, {
    status: 204,
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Authorization, Content-Type, Accept',
    },
  });
}
