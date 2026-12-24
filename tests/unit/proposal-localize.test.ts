/**
 * NupciBot proposal localization: every language renders every kind of value,
 * and no language lacks a key.
 */

import de from '@/messages/de/common.json';
import en from '@/messages/en/common.json';
import es from '@/messages/es/common.json';
import fr from '@/messages/fr/common.json';
import it_ from '@/messages/it/common.json';
import { localizeDecision, localizePreview } from '@/lib/ai/proposals/localize';
import { PROPOSAL_EXECUTORS } from '@/lib/ai/proposals/executors';
import type { ProposalPreview } from '@/lib/ai/agent/types';
import type { DecisionResult } from '@/lib/ai/proposals/types';

// executors.ts pulls these in only to run proposals.
jest.mock('@/lib/guests/api-handlers', () => ({ invalidateStatsForWedding: jest.fn() }));
jest.mock('@/lib/invoices/service', () => ({ recordInvoicePayment: jest.fn() }));
jest.mock('@/lib/db/prisma', () => ({ prisma: {} }));

const MESSAGES = { EN: en, ES: es, FR: fr, IT: it_, DE: de };
const LANGUAGES = Object.keys(MESSAGES) as Array<keyof typeof MESSAGES>;

function flatten(value: object, prefix = ''): Array<[string, string]> {
  return Object.entries(value).flatMap(([key, child]) =>
    typeof child === 'string' ? [[prefix + key, child]] : flatten(child, `${prefix}${key}.`),
  );
}

const money = (amount: string) => ({ type: 'money' as const, amount, currency: 'EUR' });

const PREVIEWS: ProposalPreview[] = [
  {
    kind: 'update_family_rsvp',
    subject: 'Smith Family',
    changes: (['yes', 'no', 'pending'] as const).map((value) => ({
      label: 'John',
      from: { type: 'attendance', value: 'pending' },
      to: { type: 'attendance', value },
    })),
    warnings: [{ code: 'members_not_found', names: ['Zoe', 'Max'] }],
  },
  {
    kind: 'assign_family_to_table',
    subject: 'Smith Family',
    changes: [
      { label: 'John', from: null, to: { type: 'table', number: 5 } },
      { label: 'Elena', from: { type: 'table', number: 2 }, to: { type: 'table', number: 5 } },
    ],
    warnings: [{ code: 'members_not_seatable', names: ['Leo'] }],
  },
  {
    kind: 'record_invoice_payment',
    subject: 'INV-001',
    changes: [
      { label: 'Payment', labelKey: 'payment', to: money('1234.50') },
      { label: 'Payment date', labelKey: 'payment_date', to: { type: 'date', value: '2026-03-05' } },
      { label: 'Method', labelKey: 'method', to: { type: 'payment_method', value: 'BANK_TRANSFER' } },
      { label: 'Reference', labelKey: 'reference', to: 'REF-9' },
      { label: 'Outstanding', labelKey: 'outstanding', from: money('800.00'), to: money('-434.50') },
    ],
    warnings: [{ code: 'overpayment', amount: '434.50', currency: 'EUR' }],
  },
];

const STALE_REASONS = [
  'rsvp_changed',
  'seating_changed',
  'table_changed',
  'table_full',
  'invoice_changed',
  'outdated_version',
];

const DECISIONS: DecisionResult[] = [
  { status: 'not_found' },
  { status: 'executed', proposalId: 'p', result: null, alreadyDecided: false },
  { status: 'executed', proposalId: 'p', result: null, alreadyDecided: true },
  { status: 'rejected', proposalId: 'p', alreadyDecided: false },
  { status: 'rejected', proposalId: 'p', alreadyDecided: true },
  { status: 'expired', proposalId: 'p' },
  ...STALE_REASONS.map((reason) => ({ status: 'stale' as const, proposalId: 'p', reason })),
  { status: 'stale', proposalId: 'p', reason: null },
  { status: 'failed', proposalId: 'p' },
  { status: 'invalid_code', attemptsLeft: 3 },
  { status: 'locked' },
];

describe('proposal messages', () => {
  const reference = flatten(en.nupcibotProposals);
  const placeholders = (text: string) => (text.match(/\{\w+\}/g) ?? []).sort();

  it.each(LANGUAGES)('%s has the same keys and placeholders as English', (language) => {
    const entries = flatten(MESSAGES[language].nupcibotProposals);
    expect(entries.map(([key]) => key)).toEqual(reference.map(([key]) => key));
    for (const [i, [, text]] of entries.entries()) {
      expect(text.trim()).not.toBe('');
      expect(placeholders(text)).toEqual(placeholders(reference[i][1]));
    }
  });

  it('has a title for every approval tool', () => {
    expect(Object.keys(en.nupcibotProposals.titles)).toEqual(
      expect.arrayContaining(Object.keys(PROPOSAL_EXECUTORS)),
    );
  });
});

describe('localizePreview', () => {
  it.each(LANGUAGES)('renders every kind in %s with nothing left over', (language) => {
    for (const preview of PREVIEWS) {
      const text = localizePreview(preview, language);
      const t = MESSAGES[language].nupcibotProposals;
      expect(text.title).toBe(t.titles[preview.kind as keyof typeof t.titles]);
      expect(text.subject).toBe(preview.subject);
      expect(text.lines).toHaveLength(preview.changes.length);
      expect(text.warnings).toHaveLength(preview.warnings!.length);
      expect([...text.lines, ...text.warnings].join('\n')).not.toMatch(/\{|\}|undefined|\[object|NaN/);
    }
  });

  it('formats values for the language', () => {
    const [rsvp, seating, payment] = PREVIEWS.map((p) => localizePreview(p, 'ES'));
    expect(rsvp.lines[0]).toBe('John: pendiente → asistirá');
    expect(rsvp.warnings[0]).toContain('Zoe, Max');
    expect(seating.lines).toEqual(['John: Mesa 5', 'Elena: Mesa 2 → Mesa 5']);
    expect(payment.lines[0]).toMatch(/^Pago: 1234,50\s€$/);
    expect(payment.lines[2]).toBe('Método: Transferencia bancaria');
    expect(localizePreview(PREVIEWS[2], 'en').lines[1]).toBe('Payment date: Mar 5, 2026');
  });

  it('still renders rows stored with English strings', () => {
    const old: ProposalPreview = {
      kind: 'record_invoice_payment',
      subject: 'INV-001',
      changes: [{ label: 'Outstanding', from: '800.00 EUR', to: '500.00 EUR' }],
      warnings: ['This payment exceeds the outstanding balance by 1.00 EUR.'],
    };
    expect(localizePreview(old, 'DE')).toMatchObject({
      lines: ['Outstanding: 800.00 EUR → 500.00 EUR'],
      warnings: old.warnings,
    });
  });

  it('copes with an unknown language, kind and currency', () => {
    const text = localizePreview(
      { kind: 'constructor', subject: 's', changes: [{ label: 'Payment', to: { type: 'money', amount: '1.00', currency: 'euros' } }] },
      'xx',
    );
    expect(text).toMatchObject({ title: en.nupcibotProposals.titles.generic, lines: ['Payment: 1.00 euros'] });
  });
});

describe('localizeDecision', () => {
  it.each(LANGUAGES)('has text for every outcome in %s', (language) => {
    for (const decision of DECISIONS) {
      const text = localizeDecision(decision, language);
      expect(text).toEqual(expect.any(String));
      expect(text).not.toMatch(/\{|\}|undefined/);
    }
  });

  it('explains why a proposal went stale, and falls back for old reasons', () => {
    const stale = (reason: string) => localizeDecision({ status: 'stale', proposalId: 'p', reason }, 'fr');
    expect(stale('table_full')).toBe(fr.nupcibotProposals.stale.table_full);
    expect(stale('The invoice changed after the proposal was made.')).toBe(fr.nupcibotProposals.decisions.stale);
  });
});
