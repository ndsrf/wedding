/**
 * Short confirmation codes for channels without buttons (WhatsApp).
 *
 * A code grants nothing by itself: the service re-checks identity, role and
 * tenant when it is used, and limits wrong attempts.
 */

import { createHmac, randomInt, timingSafeEqual } from 'crypto';

export const MAX_CODE_ATTEMPTS = 5;

export function generateCode(): string {
  return randomInt(0, 10_000).toString().padStart(4, '0');
}

/** Keyed, because a plain hash of 4 digits could be reversed by trying all of them. */
export function hashCode(proposalId: string, code: string): string {
  const secret = process.env.NEXTAUTH_SECRET;
  if (!secret) throw new Error('NEXTAUTH_SECRET is required for proposal codes');
  return createHmac('sha256', secret).update(`nupcibot-proposal-code:${proposalId}:${code}`).digest('hex');
}

export function codeMatches(proposalId: string, code: string, storedHash: string): boolean {
  const expected = Buffer.from(storedHash);
  const actual = Buffer.from(hashCode(proposalId, code));
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}
