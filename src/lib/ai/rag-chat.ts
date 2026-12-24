/**
 * RAG Chat entry points
 *
 * Thin channel adapters over the turn runner (agent/run-turn.ts): a streaming
 * Response for the web widget and a plain string for WhatsApp.
 */

import { createTextStreamResponse } from 'ai';
import { runTurn, streamTurn, type TurnParams } from './agent/run-turn';

export type RagChatParams = TurnParams;

/** Streams the reply as plain text, or answers 403 when the AI quota is used up. */
export async function streamRagChat(params: RagChatParams): Promise<Response> {
  const { textStream, limitMessage } = await streamTurn(params);
  if (limitMessage) {
    return new Response(JSON.stringify({
      success: false,
      error: { code: 'LIMIT_REACHED', message: limitMessage }
    }), {
      status: 403,
      headers: { 'Content-Type': 'application/json' }
    });
  }
  return createTextStreamResponse({ stream: textStream });
}

/** Full reply for channels that need a plain string (e.g. WhatsApp TwiML). */
export async function generateRagReply(params: RagChatParams): Promise<string> {
  return (await runTurn(params)).text;
}
