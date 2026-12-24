/**
 * At-most-once handling of admin WhatsApp messages.
 *
 * Twilio may deliver a message more than once. The unique MessageSid is claimed
 * in PostgreSQL before anything runs, and a claimed message never runs again,
 * even if the process died halfway: what it had already written is unknown, and
 * repeating a write is worse than asking the sender to check and send it again.
 */

import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'crypto';
import { prisma } from '@/lib/db/prisma';
import { errorClass } from '@/lib/ai/agent/tracing';

const RETENTION_MS = 24 * 60 * 60 * 1000;
/** Well past the 15 s Twilio waits, so a run with no reply by then has died. */
const ABANDONED_AFTER_MS = 30_000;

export type MessageClaim =
  | { status: 'new' }
  /** Already answered with these messages. */
  | { status: 'answered'; messages: string[] }
  | { status: 'in_progress' }
  | { status: 'abandoned' };

// Replies can hold guest names and live approval codes, hence encrypted at rest.
function replyKey(): Buffer {
  const secret = process.env.NEXTAUTH_SECRET;
  if (!secret) throw new Error('NEXTAUTH_SECRET is required to store WhatsApp replies');
  return createHmac('sha256', secret).update('nupcibot-whatsapp-reply').digest();
}

function encryptReply(messageSid: string, messages: string[]): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', replyKey(), iv).setAAD(Buffer.from(messageSid));
  const data = Buffer.concat([cipher.update(JSON.stringify(messages), 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64');
}

function decryptReply(messageSid: string, stored: string): string[] {
  const raw = Buffer.from(stored, 'base64');
  const decipher = createDecipheriv('aes-256-gcm', replyKey(), raw.subarray(0, 12), { authTagLength: 16 })
    .setAAD(Buffer.from(messageSid))
    .setAuthTag(raw.subarray(12, 28));
  return JSON.parse(Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8'));
}

/** Only the caller that gets "new" may handle the message. */
export async function claimMessage(messageSid: string): Promise<MessageClaim> {
  const { count } = await prisma.whatsappInboundMessage.createMany({
    data: [{ message_sid: messageSid }],
    skipDuplicates: true,
  });
  if (count === 1) return { status: 'new' };

  const existing = await prisma.whatsappInboundMessage.findUnique({ where: { message_sid: messageSid } });
  if (existing?.reply) {
    try {
      return { status: 'answered', messages: decryptReply(messageSid, existing.reply) };
    } catch (err) {
      console.error(`[TWILIO_INBOUND] Could not read a stored reply: ${errorClass(err)}`);
      return { status: 'answered', messages: [] };
    }
  }
  const abandoned = existing !== null && Date.now() - existing.created_at.getTime() > ABANDONED_AFTER_MS;
  return { status: abandoned ? 'abandoned' : 'in_progress' };
}

export async function saveReply(messageSid: string, messages: string[]): Promise<void> {
  await prisma.whatsappInboundMessage.updateMany({
    where: { message_sid: messageSid },
    data: { reply: encryptReply(messageSid, messages) },
  });
}

export async function deleteOldMessages(now = new Date()): Promise<number> {
  const { count } = await prisma.whatsappInboundMessage.deleteMany({
    where: { created_at: { lte: new Date(now.getTime() - RETENTION_MS) } },
  });
  return count;
}
