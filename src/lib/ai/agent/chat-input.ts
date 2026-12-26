/**
 * Validation of the parts of a chat request that come from the client.
 * Free of AI SDK imports so routes and tests can load it on its own.
 */

import { z } from 'zod';
import type { ChatMessage } from '../nupcibot';

export const MAX_HISTORY_MESSAGES = 20;
export const MAX_MESSAGE_LENGTH = 4000;

const historyEntry = z.object({ role: z.enum(['user', 'assistant']), content: z.string() });

/**
 * Keeps the last valid messages and drops the rest. A forged "system" or "tool"
 * entry never reaches the model.
 */
export function parseHistory(history: unknown): ChatMessage[] {
  if (!Array.isArray(history)) return [];
  return history.slice(-MAX_HISTORY_MESSAGES).flatMap((entry) => {
    const parsed = historyEntry.safeParse(entry);
    if (!parsed.success || !parsed.data.content.trim()) return [];
    return [{ role: parsed.data.role, content: parsed.data.content.slice(0, MAX_MESSAGE_LENGTH) }];
  });
}

/** The id only groups a conversation's turns, so a malformed one is ignored. */
export function parseConversationId(value: unknown): string | undefined {
  const parsed = z.uuid().safeParse(value);
  return parsed.success ? parsed.data : undefined;
}
