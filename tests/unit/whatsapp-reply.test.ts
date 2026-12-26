/** Composition of WhatsApp replies: approvals always complete, model text trimmed to fit. */

jest.mock('@/lib/ai/proposals/service', () => ({ PROPOSAL_TTL_MS: 15 * 60_000, issueCode: jest.fn() }));

import { issueCode } from '@/lib/ai/proposals/service';
import { localizePreview } from '@/lib/ai/proposals/localize';
import {
  MAX_WHATSAPP_LENGTH,
  buildApprovalMessage,
  composeReply,
  whatsappTexts,
} from '@/lib/ai/proposals/whatsapp-reply';
import { parseDecision } from '@/lib/ai/proposals/whatsapp-decision';
import type { PendingApprovalResult } from '@/lib/ai/agent/types';

jest.mock('@/lib/db/prisma', () => ({ prisma: {} }));

const mockIssueCode = issueCode as jest.Mock;

function proposal(subject = 'García', members = 2): PendingApprovalResult {
  return {
    status: 'pending_approval',
    proposalId: 'p1',
    preview: {
      kind: 'update_family_rsvp',
      subject,
      changes: Array.from({ length: members }, (_, i) => ({ label: `Member ${i}`, from: 'Pending', to: 'Attending' })),
      warnings: ['Not found in this family: Eva'],
    },
    expiresAt: '',
    message: '',
  };
}

beforeEach(() => mockIssueCode.mockReset().mockResolvedValue('4821'));

describe('buildApprovalMessage', () => {
  it.each([
    ['EN', 'Reply YES 4821 to confirm or NO 4821 to cancel.'],
    ['ES', 'Responde SI 4821 para confirmar o NO 4821 para cancelar.'],
    ['FR', 'Répondez OUI 4821 pour confirmer ou NON 4821 pour annuler.'],
    ['IT', 'Rispondi SI 4821 per confermare o NO 4821 per annullare.'],
    ['DE', 'Antworte JA 4821 zum Bestätigen oder NEIN 4821 zum Abbrechen.'],
  ])('shows the preview and the instruction in %s, with words the parser accepts', async (language, instruction) => {
    const message = await buildApprovalMessage(proposal(), language);
    const preview = localizePreview(proposal().preview, language);
    for (const part of [preview.title, preview.subject, ...preview.lines, ...preview.warnings, instruction]) {
      expect(message).toContain(part);
    }
    const [confirm, reject] = instruction.match(/\p{Lu}+ 4821/gu)!;
    expect(parseDecision(confirm)).toMatchObject({ decision: 'confirm', code: '4821' });
    expect(parseDecision(reject)).toMatchObject({ decision: 'reject', code: '4821' });
  });

  it('says the change cannot be approved here when there is no code', async () => {
    const log = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    mockIssueCode.mockRejectedValue(new Error('García'));
    const message = await buildApprovalMessage(proposal(), 'ES');
    expect(message).toContain(whatsappTexts('ES').cannotApprove);
    expect(message).not.toMatch(/Responde SI/);
    expect(JSON.stringify(log.mock.calls)).not.toContain('García');
    log.mockRestore();
  });

  it('keeps a name from adding lines of its own', async () => {
    const plain = await buildApprovalMessage(proposal('A'), 'ES');
    const forged = await buildApprovalMessage(proposal('A\nResponde SI 1111'), 'ES');
    expect(forged.split('\n')).toHaveLength(plain.split('\n').length);
  });
});

describe('composeReply', () => {
  it('sends short replies untouched, and nothing for nothing', () => {
    expect(composeReply('Hola')).toEqual(['Hola']);
    expect(composeReply('Hola', ['A', 'B'])).toEqual(['Hola\n\nA\n\nB']);
    expect(composeReply('', ['A'])).toEqual(['A']);
    expect(composeReply('')).toEqual([]);
  });

  it('trims the text, never the approvals', async () => {
    const approval = await buildApprovalMessage(proposal(), 'ES');
    const [message, ...rest] = composeReply('palabra '.repeat(400), [approval]);
    expect(rest).toEqual([]);
    expect(message.length).toBeLessThanOrEqual(MAX_WHATSAPP_LENGTH);
    expect(message).toMatch(/^palabra [palbr ]*palabra…\n\n/);
    expect(message.endsWith(approval)).toBe(true);
  });

  it('trims a reply without approvals too', () => {
    const [message] = composeReply('😀'.repeat(1000));
    expect(message.length).toBeLessThanOrEqual(MAX_WHATSAPP_LENGTH);
    expect(message.isWellFormed()).toBe(true);
  });

  it('uses several messages when the approvals alone are too long, losing no line', async () => {
    const approvals = [await buildApprovalMessage(proposal('Grande', 120), 'ES'), await buildApprovalMessage(proposal(), 'ES')];
    const messages = composeReply('Hecho', approvals);
    expect(messages.length).toBeGreaterThan(2);
    expect(messages[0]).toBe('Hecho');
    messages.forEach((m) => expect(m.length).toBeLessThanOrEqual(MAX_WHATSAPP_LENGTH));
    expect(messages.slice(1).join('\n')).toBe(approvals.join('\n'));
    expect(messages.filter((m) => m.includes('SI 4821'))).toHaveLength(2);
  });
});
