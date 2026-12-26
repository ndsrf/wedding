/**
 * Reads approval decisions ("SI 4821") from WhatsApp messages, without a model.
 *
 * Only a message that is nothing but a decision counts: anything else, however
 * close, must never commit a change.
 */

import { prisma } from '@/lib/db/prisma';
import { MAX_CODE_ATTEMPTS, codeMatches } from './codes';

// Without accents and in lower case. Accepted whatever the wedding language is:
// no word means yes in one of these languages and no in another.
const CONFIRM_WORDS = new Set([
  'yes', 'confirm',
  'si', 'confirmar', 'confirmo', 'confirma',
  'oui', 'confirmer', 'confirme',
  'conferma', 'confermo', 'confermare',
  'ja', 'bestatigen', 'bestaetigen', 'bestatige', 'bestaetige',
]);
const REJECT_WORDS = new Set([
  'no', 'cancel', 'reject',
  'cancelar', 'cancelo', 'cancela', 'rechazar', 'rechazo',
  'non', 'annuler', 'annule', 'refuser',
  'annulla', 'annullo', 'annullare', 'rifiuta', 'rifiuto',
  'nein', 'abbrechen', 'ablehnen', 'stornieren',
]);

export type ParsedDecision =
  | { kind: 'decision'; decision: 'confirm' | 'reject'; code: string }
  /** A bare yes or no, a bare code, or a malformed decision. Never enough to act on. */
  | { kind: 'incomplete'; /** Only yes/no words: it may answer a question. */ bare: boolean };

const isCode = (token: string) => /^[0-9]{4}$/.test(token);

/** Null when the message is ordinary conversation. */
export function parseDecision(message: string): ParsedDecision | null {
  const text = message.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
  const tokens: string[] = text.match(/\p{L}+|\p{N}+/gu) ?? [];
  const [word, code] = tokens;
  const isKeyword = (token: string) => CONFIRM_WORDS.has(token) || REJECT_WORDS.has(token);

  if (tokens.length === 2 && isKeyword(word) && isCode(code) && !text.includes('?')) {
    return { kind: 'decision', decision: CONFIRM_WORDS.has(word) ? 'confirm' : 'reject', code };
  }
  const onlyDecisionParts = tokens.every((token) => isKeyword(token) || /^\p{N}+$/u.test(token));
  if (onlyDecisionParts && (tokens.some(isKeyword) || (tokens.length === 1 && isCode(word)))) {
    return { kind: 'incomplete', bare: tokens.every(isKeyword) };
  }
  return null;
}

/** The message without its digits, for the chat history the model reads. */
export function withoutCode(message: string): string {
  return message.replace(/\p{N}+/gu, '').trim();
}

function pendingWithCode(adminId: string) {
  return prisma.agentActionProposal.findMany({
    where: { actor_id: adminId, status: 'PENDING', code_hash: { not: null } },
    select: { id: true, code_hash: true, code_attempts: true, expires_at: true },
  });
}

/** Whether the admin was sent a code that still works. */
export async function isAwaitingCode(adminId: string): Promise<boolean> {
  const now = new Date();
  return (await pendingWithCode(adminId)).some((p) => p.expires_at > now && p.code_attempts < MAX_CODE_ATTEMPTS);
}

/** Whether the admin was ever sent this code, whatever became of its proposal. */
export async function wasSentCode(adminId: string, code: string): Promise<boolean> {
  const sent = await prisma.agentActionProposal.findMany({
    where: { actor_id: adminId, code_hash: { not: null } },
    select: { id: true, code_hash: true },
  });
  return sent.some((p) => codeMatches(p.id, code, p.code_hash!));
}

/**
 * Hides the admin's own pending codes in a message that is about to reach the
 * model or the chat history, e.g. "sí al 4821 por favor".
 */
export async function maskPendingCodes(adminId: string, message: string): Promise<string> {
  const candidate = /(?<!\p{N})\p{N}{4}(?!\p{N})/gu;
  if (message.search(candidate) === -1) return message;
  const pending = await pendingWithCode(adminId);
  return message.replace(candidate, (digits) =>
    pending.some((p) => codeMatches(p.id, digits.normalize('NFKD'), p.code_hash!)) ? '****' : digits,
  );
}
