/**
 * Builds NupciBot's WhatsApp replies. The approval instructions and their codes
 * are written here, by code: the model never sees or produces them.
 */

import { Language } from '@prisma/client';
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

const TEXTS: Record<Language, Texts> = {
  EN: {
    instruction: (code) => `Reply YES ${code} to confirm or NO ${code} to cancel. It expires in ${TTL_MINUTES} minutes.`,
    cannotApprove: 'This change cannot be approved here. Nothing has been applied.',
    codeReminder: 'You have a change waiting for your approval. To decide, reply YES or NO followed by its 4-digit code, one change per message.',
    interrupted: 'Sorry, I could not finish handling your message. Some changes may already have been saved, so please check before sending it again.',
    ambiguousPhone: 'This phone number is registered for more than one wedding, so I cannot tell which wedding you mean and have done nothing. Please ask your planner to correct the number.',
  },
  ES: {
    instruction: (code) => `Responde SI ${code} para confirmar o NO ${code} para cancelar. Caduca en ${TTL_MINUTES} minutos.`,
    cannotApprove: 'Este cambio no se puede aprobar por aquí. No se ha aplicado nada.',
    codeReminder: 'Tienes un cambio pendiente de aprobación. Para decidir, responde SI o NO seguido de su código de 4 cifras, un cambio por mensaje.',
    interrupted: 'Lo siento, no he podido terminar de procesar tu mensaje. Puede que algunos cambios ya se hayan guardado, así que compruébalo antes de volver a enviarlo.',
    ambiguousPhone: 'Este número está registrado en más de una boda, así que no puedo saber a qué boda te refieres y no he hecho nada. Pide a tu wedding planner que corrija el número.',
  },
  FR: {
    instruction: (code) => `Répondez OUI ${code} pour confirmer ou NON ${code} pour annuler. Expire dans ${TTL_MINUTES} minutes.`,
    cannotApprove: "Cette modification ne peut pas être approuvée ici. Rien n'a été appliqué.",
    codeReminder: "Une modification attend votre approbation. Pour décider, répondez OUI ou NON suivi de son code à 4 chiffres, une modification par message.",
    interrupted: "Désolé, je n'ai pas pu finir de traiter votre message. Certaines modifications ont peut-être déjà été enregistrées : vérifiez avant de le renvoyer.",
    ambiguousPhone: "Ce numéro est enregistré pour plusieurs mariages : je ne peux pas savoir de quel mariage il s'agit et je n'ai rien fait. Demandez à votre wedding planner de corriger le numéro.",
  },
  IT: {
    instruction: (code) => `Rispondi SI ${code} per confermare o NO ${code} per annullare. Scade tra ${TTL_MINUTES} minuti.`,
    cannotApprove: 'Questa modifica non può essere approvata qui. Non è stato applicato nulla.',
    codeReminder: 'Hai una modifica in attesa di approvazione. Per decidere, rispondi SI o NO seguito dal suo codice di 4 cifre, una modifica per messaggio.',
    interrupted: 'Mi dispiace, non sono riuscito a finire di elaborare il tuo messaggio. Alcune modifiche potrebbero essere già state salvate: controlla prima di inviarlo di nuovo.',
    ambiguousPhone: 'Questo numero è registrato per più di un matrimonio, quindi non posso sapere a quale matrimonio ti riferisci e non ho fatto nulla. Chiedi al tuo wedding planner di correggere il numero.',
  },
  DE: {
    instruction: (code) => `Antworte JA ${code} zum Bestätigen oder NEIN ${code} zum Abbrechen. Gültig für ${TTL_MINUTES} Minuten.`,
    cannotApprove: 'Diese Änderung kann hier nicht freigegeben werden. Es wurde nichts übernommen.',
    codeReminder: 'Eine Änderung wartet auf deine Freigabe. Antworte zum Entscheiden mit JA oder NEIN und dem 4-stelligen Code, eine Änderung pro Nachricht.',
    interrupted: 'Leider konnte ich deine Nachricht nicht fertig bearbeiten. Einige Änderungen wurden möglicherweise schon gespeichert. Bitte prüfe das, bevor du sie noch einmal sendest.',
    ambiguousPhone: 'Diese Nummer ist für mehrere Hochzeiten hinterlegt. Ich kann daher nicht erkennen, welche Hochzeit gemeint ist, und habe nichts getan. Bitte lass die Nummer von deinem Wedding Planner korrigieren.',
  },
};

export function whatsappTexts(language: string): Texts {
  return Object.hasOwn(TEXTS, language) ? TEXTS[language as Language] : TEXTS.EN;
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
