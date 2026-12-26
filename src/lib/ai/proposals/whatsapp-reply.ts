/**
 * Builds NupciBot's WhatsApp replies. The approval instructions and their codes
 * are written here, by code: the model never sees or produces them.
 */

import { Language } from '@prisma/client';
import de from '@/messages/de/common.json';
import en from '@/messages/en/common.json';
import es from '@/messages/es/common.json';
import fr from '@/messages/fr/common.json';
import it from '@/messages/it/common.json';
import type { PendingApprovalResult } from '@/lib/ai/agent/types';
import { errorClass } from '@/lib/ai/agent/tracing';
import { localizePreview } from './localize';
import { PROPOSAL_TTL_MS, issueCode } from './service';

/** Twilio refuses longer message bodies. */
export const MAX_WHATSAPP_LENGTH = 1600;
/** Below this, what is left of the model's text is not worth reading: send it separately. */
const MIN_TEXT_LENGTH = 200;

const TTL_MINUTES = PROPOSAL_TTL_MS / 60_000;

interface Texts {
  instruction: (code: string) => string;
  cannotApprove: string;
  codeReminder: string;
  interrupted: string;
  ambiguousPhone: string;
}

const MESSAGES: Record<Language, typeof en.nupcibotProposals.whatsapp> = {
  EN: en.nupcibotProposals.whatsapp,
  ES: es.nupcibotProposals.whatsapp,
  FR: fr.nupcibotProposals.whatsapp,
  IT: it.nupcibotProposals.whatsapp,
  DE: de.nupcibotProposals.whatsapp,
};

export function whatsappTexts(language: string): Texts {
  const messages = Object.hasOwn(MESSAGES, language) ? MESSAGES[language as Language] : MESSAGES.EN;
  return {
    ...messages,
    instruction: (code) =>
      messages.instruction.replaceAll('{code}', code).replace('{minutes}', String(TTL_MINUTES)),
  };
}

/** The change and how to decide on it. Holds a live code: send it, never store or log it in clear. */
export async function buildApprovalMessage(proposal: PendingApprovalResult, language: string): Promise<string> {
  const texts = whatsappTexts(language);
  const { title, subject, lines, warnings } = localizePreview(proposal.preview, language);
  let instruction: string;
  try {
    instruction = texts.instruction(await issueCode(proposal.proposalId));
  } catch (err) {
    console.error(`[PROPOSALS] Could not issue a WhatsApp code: ${errorClass(err)}`);
    instruction = texts.cannotApprove;
  }
  return [`*${title}: ${subject}*`, ...lines.map((l) => `- ${l}`), ...warnings.map((w) => `⚠️ ${w}`), instruction]
    // Names come from guests and must not be able to fake a line of their own.
    .map((line) => line.replace(/\s+/g, ' '))
    .join('\n');
}

function trimText(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max - 1);
  const lastSpace = cut.search(/\s\S*$/);
  const kept = lastSpace > max / 2 ? cut.slice(0, lastSpace) : cut.replace(/[\uD800-\uDBFF]$/, '');
  return `${kept.trimEnd()}…`;
}

/** Splits between lines, so an instruction is never cut from its code. */
function splitLines(text: string): string[] {
  const messages: string[] = [];
  let current = '';
  for (const line of text.split('\n')) {
    for (let rest = line; rest; rest = rest.slice(MAX_WHATSAPP_LENGTH)) {
      const piece = rest.slice(0, MAX_WHATSAPP_LENGTH);
      if (current && current.length + 1 + piece.length > MAX_WHATSAPP_LENGTH) {
        messages.push(current);
        current = piece;
      } else {
        current = current ? `${current}\n${piece}` : piece;
      }
    }
  }
  return current ? [...messages, current] : messages;
}

/**
 * The messages to send: one if everything fits after trimming the model's text,
 * several if the approvals alone are too long. Approvals are never trimmed.
 */
export function composeReply(text: string, approvals: string[] = []): string[] {
  const appendix = approvals.join('\n\n');
  const room = MAX_WHATSAPP_LENGTH - (appendix ? appendix.length + 2 : 0);
  if (text.length <= room || room >= MIN_TEXT_LENGTH) {
    return [[trimText(text, room), appendix].filter(Boolean).join('\n\n')].filter(Boolean);
  }
  return [trimText(text, MAX_WHATSAPP_LENGTH), ...approvals.flatMap(splitLines)].filter(Boolean);
}
