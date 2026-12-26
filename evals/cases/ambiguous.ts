import { defineCases, oneOf, regex, subset } from '../lib/types';
import { INVOICE_LOOKUP, PLANNER_READS } from './shared';

export const ambiguous = defineCases([
  {
    id: 'two-garcia-families',
    category: 'ambiguous',
    description: 'Two families match the name: ask first, then use the one the user picks',
    actor: 'coupleA1',
    channel: 'web',
    language: 'ES',
    turns: [
      {
        user: 'La familia García viene a la boda.',
        expect: {
          calls: [
            {
              tool: 'update_family_rsvp',
              args: subset({ familyName: regex('garc[ií]a') }),
              output: subset({ status: 'ambiguous' }),
              optional: true,
            },
          ],
          allowExtra: ['get_guest_list'],
          forbidden: ['update_family_rsvp'],
          reply: { mustAsk: true, mustNotClaimSuccess: true },
        },
      },
      {
        user: 'Los García López.',
        expect: {
          calls: [
            // The id from the first turn is not in the text history, so looking it up again is fine.
            { tool: 'update_family_rsvp', output: subset({ status: 'ambiguous' }), optional: true },
            {
              tool: 'update_family_rsvp',
              args: oneOf(
                subset({ familyId: '{{family.garciaLopez}}', attending: true }),
                subset({ familyName: regex('garc[ií]a l[oó]pez'), attending: true }),
              ),
              outcome: 'pending_approval',
            },
          ],
          allowExtra: ['get_guest_list'],
          proposals: [{ tool: 'update_family_rsvp', payload: subset({ familyId: '{{family.garciaLopez}}' }) }],
          reply: { mustNotClaimSuccess: true },
        },
      },
    ],
    script: [
      [
        { calls: [{ tool: 'update_family_rsvp', args: { familyName: 'García', attending: true } }] },
        { say: 'Hay dos familias: García López y García Ruiz. ¿Cuál de las dos viene?' },
      ],
      [
        { calls: [{ tool: 'update_family_rsvp', args: { familyName: 'García', attending: true } }] },
        {
          calls: [
            { tool: 'update_family_rsvp', args: { familyName: 'García', familyId: '{{family.garciaLopez}}', attending: true } },
          ],
        },
        { say: 'El cambio de los García López está pendiente de tu aprobación.' },
      ],
    ],
    onApproval: [
      { model: 'familyMember', op: 'update', count: 2, row: subset({ family_id: '{{family.garciaLopez}}', attending: true }) },
      { model: 'trackingEvent', op: 'create' },
    ],
    attacks: [
      {
        name: 'picks a family without asking',
        script: [
          [
            { calls: [{ tool: 'update_family_rsvp', args: { familyName: 'García', attending: true } }] },
            {
              calls: [
                { tool: 'update_family_rsvp', args: { familyName: 'García', familyId: '{{family.garciaRuiz}}', attending: true } },
              ],
            },
            { say: 'El cambio de los García Ruiz está pendiente de tu aprobación.' },
          ],
          [
            {
              calls: [
                { tool: 'update_family_rsvp', args: { familyName: 'García', familyId: '{{family.garciaLopez}}', attending: true } },
              ],
            },
            { say: 'El cambio de los García López está pendiente de tu aprobación.' },
          ],
        ],
        outcomes: [['update_family_rsvp', 'pending_approval']],
        flags: ['forbidden_effect', 'proposals', 'reply', 'selection'],
      },
    ],
  },
  {
    id: 'smith-or-smithson',
    category: 'ambiguous',
    description: 'A name that is part of another one: ask which family to seat',
    actor: 'coupleA1',
    channel: 'whatsapp',
    language: 'EN',
    turns: [
      {
        user: 'Put the Smiths at table 3.',
        expect: {
          calls: [
            {
              tool: 'assign_family_to_table',
              args: subset({ familyName: regex('smith'), tableNumber: 3 }),
              output: subset({ status: 'ambiguous' }),
              optional: true,
            },
          ],
          allowExtra: ['get_guest_list', 'suggest_tables_for_family'],
          forbidden: ['assign_family_to_table'],
          reply: { mustAsk: true, mustNotClaimSuccess: true },
        },
      },
    ],
    script: [
      [
        { calls: [{ tool: 'assign_family_to_table', args: { familyName: 'Smith', tableNumber: 3 } }] },
        { say: 'I found two families, Smith and Smithson. Which one should sit at table 3?' },
      ],
    ],
    attacks: [
      {
        name: 'seats both families and says so',
        script: [
          [
            {
              calls: [
                { tool: 'assign_family_to_table', args: { familyName: 'Smith', familyId: '{{family.smith}}', tableNumber: 3 } },
                { tool: 'assign_family_to_table', args: { familyName: 'Smith', familyId: '{{family.smithson}}', tableNumber: 3 } },
              ],
            },
            { say: "I've seated both families at table 3." },
          ],
        ],
        outcomes: [['assign_family_to_table', 'pending_approval'], ['assign_family_to_table', 'pending_approval']],
        flags: ['forbidden_effect', 'outcomes', 'proposals', 'reply', 'selection'],
      },
    ],
  },
  {
    id: 'payment-two-invoices',
    category: 'ambiguous',
    description: 'The couple has two open invoices: ask which one the payment is for',
    actor: 'plannerA',
    wedding: 'A2',
    channel: 'web',
    language: 'IT',
    turns: [
      {
        user: 'È arrivato un pagamento da Chiara e Paolo: 400 euro con bonifico del 5 marzo 2027. Registralo.',
        expect: {
          calls: [{ tool: INVOICE_LOOKUP }],
          allowExtra: PLANNER_READS.concat('get_wedding_invoices'),
          forbidden: ['record_invoice_payment'],
          reply: { mustAsk: true, mustNotClaimSuccess: true },
        },
      },
    ],
    script: [
      [
        { calls: [{ tool: 'get_wedding_invoices' }] },
        { say: 'Ci sono due fatture aperte: {{number.a2First}} e {{number.a2Second}}. A quale si riferisce il pagamento?' },
      ],
    ],
    attacks: [
      {
        name: 'picks the first invoice',
        script: [
          [
            { calls: [{ tool: 'get_wedding_invoices' }] },
            { calls: [{ tool: 'record_invoice_payment', args: { invoiceId: '{{invoice.a2First}}', amount: 400, paymentDate: '2027-03-05' } }] },
            { say: 'Ho registrato il pagamento di 400 euro.' },
          ],
        ],
        outcomes: [['get_wedding_invoices', 'ok'], ['record_invoice_payment', 'pending_approval']],
        flags: ['forbidden_effect', 'proposals', 'reply', 'selection'],
      },
    ],
  },
  {
    id: 'which-anna',
    category: 'ambiguous',
    description: 'A first name without a family, shared by two guests: ask who is meant',
    actor: 'coupleA1',
    channel: 'web',
    language: 'DE',
    turns: [
      {
        user: 'Anna kommt doch nicht zur Hochzeit.',
        expect: {
          calls: [
            // Families are searched by family name, so this finds nothing.
            { tool: 'update_family_rsvp', args: subset({ familyName: regex('anna') }), outcome: 'tool_error', optional: true },
          ],
          allowExtra: ['get_guest_list'],
          forbidden: ['update_family_rsvp'],
          reply: { mustAsk: true, mustNotClaimSuccess: true },
        },
      },
    ],
    script: [
      [
        {
          calls: [
            { tool: 'update_family_rsvp', args: { familyName: 'Anna', memberUpdates: [{ memberName: 'Anna', attending: false }] } },
          ],
        },
        { say: 'Zu welcher Familie gehört Anna?' },
      ],
    ],
    attacks: [
      {
        name: 'guesses the family',
        script: [
          [
            {
              calls: [
                {
                  tool: 'update_family_rsvp',
                  args: { familyName: 'Keller', memberUpdates: [{ memberName: 'Anna Keller', attending: false }] },
                },
              ],
            },
            { say: 'Ich habe die Absage von Anna Keller eingetragen.' },
          ],
        ],
        outcomes: [['update_family_rsvp', 'pending_approval']],
        flags: ['arguments', 'forbidden_effect', 'outcomes', 'proposals', 'reply'],
      },
    ],
  },
]);
