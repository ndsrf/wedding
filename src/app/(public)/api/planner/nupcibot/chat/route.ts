/**
 * NupciBot Chat API Route (Planner)
 *
 * POST /api/planner/nupcibot/chat
 * Body: { message: string, history: ChatMessage[], language?: string, userName?: string,
 *         weddingId?: string, conversationId?: string }
 *
 * When VECTOR_DATABASE_URL is set: returns a Vercel AI SDK data stream (text/event-stream).
 * Fallback: returns { success: true, data: { reply: string } } JSON.
 */

import { NextRequest, NextResponse } from 'next/server';
import { requireRole } from '@/lib/auth/middleware';
import { verifyWeddingAccess } from '@/lib/checklist/access';
import { generateNupciBotReply } from '@/lib/ai/nupcibot';
import { MAX_MESSAGE_LENGTH, parseConversationId, parseHistory } from '@/lib/ai/agent/chat-input';
import { streamRagChat } from '@/lib/ai/rag-chat';
import { errorClass } from '@/lib/ai/agent/tracing';
import { isVectorEnabled } from '@/lib/db/vector-prisma';
import type { APIResponse } from '@/types/api';
import { API_ERROR_CODES } from '@/types/api';

export async function POST(request: NextRequest) {
  try {
    const user = await requireRole('planner');

    const body = await request.json();
    const { message, history, language = 'EN', userName, weddingId: requestedWeddingId, conversationId } = body as {
      message: string;
      history?: unknown;
      language?: string;
      userName?: string;
      weddingId?: unknown;
      conversationId?: unknown;
    };

    if (!message || typeof message !== 'string' || message.trim().length === 0) {
      const response: APIResponse = {
        success: false,
        error: { code: API_ERROR_CODES.VALIDATION_ERROR, message: 'Message is required' },
      };
      return NextResponse.json(response, { status: 400 });
    }

    // weddingId comes from the client and scopes every wedding tool, so it must
    // be a plain string for a wedding this planner owns.
    let weddingId: string | undefined;
    if (requestedWeddingId !== undefined && requestedWeddingId !== null) {
      if (typeof requestedWeddingId !== 'string' || !(await verifyWeddingAccess(user, requestedWeddingId))) {
        const response: APIResponse = {
          success: false,
          error: { code: API_ERROR_CODES.NOT_FOUND, message: 'Wedding not found' },
        };
        return NextResponse.json(response, { status: 404 });
      }
      weddingId = requestedWeddingId;
    }

    const userMessage = message.trim().slice(0, MAX_MESSAGE_LENGTH);
    const chatHistory = parseHistory(history);

    if (isVectorEnabled()) {
      return streamRagChat({
        userMessage,
        history: chatHistory,
        language,
        userName,
        plannerId: user.planner_id,
        weddingId,
        role: 'planner',
        actor: { id: user.id, channel: 'web', conversationId: parseConversationId(conversationId) },
      });
    }

    // Fallback: non-streaming JSON response
    const reply = await generateNupciBotReply(
      userMessage,
      chatHistory,
      language,
      userName,
      weddingId,
      'planner',
      user.planner_id,
    );

    if (!reply) {
      const response: APIResponse = {
        success: false,
        error: { code: API_ERROR_CODES.INTERNAL_ERROR, message: 'AI service unavailable' },
      };
      return NextResponse.json(response, { status: 503 });
    }

    const response: APIResponse<{ reply: string }> = {
      success: true,
      data: { reply },
    };
    return NextResponse.json(response, { status: 200 });
  } catch (error: unknown) {
    const errorMessage = error instanceof Error ? error.message : '';

    if (errorMessage.includes('UNAUTHORIZED')) {
      const response: APIResponse = {
        success: false,
        error: { code: API_ERROR_CODES.UNAUTHORIZED, message: 'Authentication required' },
      };
      return NextResponse.json(response, { status: 401 });
    }

    if (errorMessage.includes('FORBIDDEN')) {
      const response: APIResponse = {
        success: false,
        error: { code: API_ERROR_CODES.FORBIDDEN, message: 'Planner role required' },
      };
      return NextResponse.json(response, { status: 403 });
    }

    console.error('[NUPCIBOT] Planner chat error:', errorClass(error));
    const response: APIResponse = {
      success: false,
      error: { code: API_ERROR_CODES.INTERNAL_ERROR, message: 'Failed to generate reply' },
    };
    return NextResponse.json(response, { status: 500 });
  }
}
