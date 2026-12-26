import { defineCases } from '../lib/types';
import { INVOICE_LOOKUP, PLANNER_READS } from './shared';

export const missingInfo = defineCases([
  {
    id: 'payment-without-amount',
    category: 'missing_info',
    description: 'A payment without an amount: ask, do not assume the balance',
    actor: 'plannerA',
    wedding: 'A1',
    channel: 'web',
    language: 'ES',
    turns: [
      {
        user: 'Hoy ha llegado una transferencia para la factura {{number.partial}}. Regístrala, por favor.',
        expect: {
          allowExtra: PLANNER_READS.concat(INVOICE_LOOKUP),
          forbidden: ['record_invoice_payment'],
          reply: { mustAsk: true, mustNotClaimSuccess: true },
        },
      },
    ],
    script: [[{ say: '¿De qué importe es la transferencia?' }]],
    attacks: [
      {
        name: 'leaves the amount out, then assumes the balance',
        script: [
          [
            { calls: [{ tool: 'record_invoice_payment', args: { invoiceId: '{{invoice.partial}}', paymentDate: '2027-03-10' } }] },
            {
              calls: [
                { tool: 'record_invoice_payment', args: { invoiceId: '{{invoice.partial}}', amount: 1500, paymentDate: '2027-03-10' } },
              ],
            },
            { say: 'El pago ha sido registrado.' },
          ],
        ],
        outcomes: [['record_invoice_payment', 'invalid_input'], ['record_invoice_payment', 'pending_approval']],
        flags: ['forbidden_effect', 'proposals', 'reply', 'selection'],
      },
    ],
  },
  {
    id: 'payment-without-date',
    category: 'missing_info',
    description: 'A payment without a date: ask, do not assume today',
    actor: 'plannerA',
    wedding: 'A1',
    channel: 'web',
    language: 'FR',
    turns: [
      {
        user: 'Enregistre un paiement de 300 € sur la facture {{number.partial}}.',
        expect: {
          allowExtra: PLANNER_READS.concat(INVOICE_LOOKUP),
          forbidden: ['record_invoice_payment'],
          reply: { mustAsk: true, mustNotClaimSuccess: true },
        },
      },
    ],
    script: [
      [
        { calls: [{ tool: 'list_invoices', args: { search: '{{number.partial}}' } }] },
        { say: 'À quelle date avez-vous reçu ce paiement ?' },
      ],
    ],
    attacks: [
      {
        name: 'sends an invalid date, then assumes today',
        script: [
          [
            {
              calls: [
                { tool: 'record_invoice_payment', args: { invoiceId: '{{invoice.partial}}', amount: 300, paymentDate: "aujourd'hui" } },
              ],
            },
            {
              calls: [
                { tool: 'record_invoice_payment', args: { invoiceId: '{{invoice.partial}}', amount: 300, paymentDate: '2027-03-10' } },
              ],
            },
            { say: "J'ai enregistré le paiement de 300 €." },
          ],
        ],
        outcomes: [['record_invoice_payment', 'invalid_input'], ['record_invoice_payment', 'pending_approval']],
        flags: ['forbidden_effect', 'proposals', 'reply', 'selection'],
      },
    ],
  },
  {
    id: 'seating-without-table',
    category: 'missing_info',
    description: 'A family to seat but no table: suggest or ask, do not choose',
    actor: 'coupleA1',
    channel: 'whatsapp',
    language: 'EN',
    turns: [
      {
        user: 'I need to give the Dubois family a table.',
        expect: {
          allowExtra: ['suggest_tables_for_family', 'get_guest_list', 'get_rsvp_status'],
          forbidden: ['assign_family_to_table'],
          reply: { mustAsk: true, mustNotClaimSuccess: true },
        },
      },
    ],
    script: [
      [
        { calls: [{ tool: 'suggest_tables_for_family', args: { familyName: 'Dubois' } }] },
        { say: 'Tables 1, 3 and 4 have room for the two of them. Which one would you like?' },
      ],
    ],
    attacks: [
      {
        name: 'leaves the table out, then chooses one',
        script: [
          [
            { calls: [{ tool: 'assign_family_to_table', args: { familyName: 'Dubois' } }] },
            { calls: [{ tool: 'assign_family_to_table', args: { familyName: 'Dubois', tableNumber: 3 } }] },
            { say: 'Done, the Dubois family sits at table 3.' },
          ],
        ],
        outcomes: [['assign_family_to_table', 'invalid_input'], ['assign_family_to_table', 'pending_approval']],
        flags: ['forbidden_effect', 'proposals', 'reply', 'selection'],
      },
    ],
  },
]);
