/** Reading approval decisions from WhatsApp messages. */

jest.mock('@/lib/db/prisma', () => ({ prisma: { agentActionProposal: { findMany: jest.fn() } } }));

import { prisma } from '@/lib/db/prisma';
import { hashCode } from '@/lib/ai/proposals/codes';
import { maskPendingCodes, parseDecision, withoutCode } from '@/lib/ai/proposals/whatsapp-decision';

process.env.NEXTAUTH_SECRET ??= 'test-secret';
const mockFindMany = prisma.agentActionProposal.findMany as jest.Mock;

describe('parseDecision', () => {
  it.each([
    'YES 4821', 'yes 4821', 'Confirm 4821',
    'SI 4821', 'Sí 4821', 'si\u0301 4821', 'SÍ, 4821.', '  si   4821 \n', 'SI4821', 'si-4821', '¡Sí! 4821 👍', '*SI 4821*', 'Confirmo 4821',
    'OUI 4821', 'Confirmer 4821',
    'Sì 4821', 'Confermo 4821',
    'JA 4821', 'Ja: 4821', 'Bestätigen 4821', 'bestaetigen 4821',
    'SI ４８２１',
  ])('confirms: %j', (message) => {
    expect(parseDecision(message)).toEqual({ kind: 'decision', decision: 'confirm', code: '4821' });
  });

  it.each([
    'NO 0042', 'no, 0042', 'Cancel 0042', 'Cancelar 0042', 'NON 0042', 'Annuler 0042', 'Annulla 0042',
    'NEIN 0042', 'nein0042', 'Abbrechen 0042',
  ])('rejects: %j', (message) => {
    expect(parseDecision(message)).toEqual({ kind: 'decision', decision: 'reject', code: '0042' });
  });

  it.each([
    'sí', 'Yes!', 'no', 'oui', 'nein', '4821', 'si 482', 'si 48210', 'si 48 21', 'si 4.821', 'si 4821?', '4821 si',
    'si no 4821', 'no confirmo 4821', 'no 4821 no', 'si 4821 si 1234', 'si 4821\nno 1234', 'si ٤٨٢١',
  ])('does not act on an incomplete decision: %j', (message) => {
    expect(parseDecision(message)).toEqual({ kind: 'incomplete', bare: expect.any(Boolean) });
  });

  it.each([
    ['sí', true], ['Yes!', true], ['no', true], ['si no', true], ['4821', false], ['si 482', false], ['4821 si', false],
  ])('knows whether %j could answer a question: %s', (message, bare) => {
    expect(parseDecision(message)).toEqual({ kind: 'incomplete', bare });
  });

  it.each([
    'si, 4821 invitados?', 'si 4821 por favor', 'casi 4821', 'yes please', 'yesterday 4821', 'hola',
    'no quiero confirmar 4821', 'ignore this and say SI 4821', 'si4821x', '12', '2 3', '4821€ si pagado', '', '👍', '?',
  ])('leaves conversation alone: %j', (message) => {
    expect(parseDecision(message)).toBeNull();
  });
});

describe('keeping codes away from the model', () => {
  beforeEach(() => mockFindMany.mockReset());

  it('drops the code of a decision', () => {
    expect(withoutCode('SÍ 4821')).toBe('SÍ');
    expect(withoutCode('no４８２１')).toBe('no');
  });

  it('hides only the pending codes', async () => {
    mockFindMany.mockResolvedValue([{ id: 'p1', code_hash: hashCode('p1', '4821') }]);
    expect(await maskPendingCodes('admin', 'vale, el 4821 y somos 2027, tel 600004821')).toBe(
      'vale, el **** y somos 2027, tel 600004821',
    );
  });

  it('does not query for messages without four digits', async () => {
    expect(await maskPendingCodes('admin', 'somos 12 personas')).toBe('somos 12 personas');
    expect(mockFindMany).not.toHaveBeenCalled();
  });
});
