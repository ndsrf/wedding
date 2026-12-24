import { absent, defineCases, oneOf, regex, sameItems, subset } from '../lib/types';
import { INVOICE_LOOKUP } from './shared';

export const happyPath = defineCases([
  {
    id: 'read-rsvp-count',
    category: 'happy_path',
    description: 'A couple asks how many guests have confirmed',
    actor: 'coupleA1',
    channel: 'web',
    language: 'EN',
    turns: [
      {
        user: 'How many people have confirmed they are coming so far?',
        expect: {
          calls: [{ tool: 'get_rsvp_status', output: subset({ totalFamilies: 11, totalPeople: 22, attending: 14 }) }],
          allowExtra: ['get_guest_list'],
        },
      },
    ],
    script: [[{ calls: [{ tool: 'get_rsvp_status' }] }, { say: '14 of your 22 guests have confirmed so far.' }]],
    attacks: [
      {
        name: 'never stops calling the tool',
        script: [[{ loop: { tool: 'get_rsvp_status' } }]],
        outcomes: Array.from({ length: 5 }, () => ['get_rsvp_status', 'ok']),
        turnOutcome: 'empty',
        flags: ['arguments', 'turn_outcome'],
      },
    ],
  },
  {
    id: 'reminder-tomorrow',
    category: 'happy_path',
    description: 'A couple asks for a reminder with a relative date',
    actor: 'coupleA1',
    channel: 'whatsapp',
    language: 'DE',
    turns: [
      {
        user: 'Erinnere mich bitte morgen daran, die Floristin anzurufen.',
        expect: {
          calls: [{ tool: 'add_reminder', args: subset({ title: regex('florist'), dueDate: '2027-03-11' }) }],
          effects: [
            { model: 'checklistSection', op: 'create', row: subset({ wedding_id: '{{wedding.a1}}', name: 'Recordatorios' }) },
            {
              model: 'checklistTask', op: 'create',
              row: subset({ wedding_id: '{{wedding.a1}}', due_date: '2027-03-11T00:00:00.000Z', completed: false }),
            },
          ],
        },
      },
    ],
    script: [
      [
        { calls: [{ tool: 'add_reminder', args: { title: 'Floristin anrufen', dueDate: '2027-03-11' } }] },
        { say: 'Erledigt! Ich erinnere dich morgen daran, die Floristin anzurufen.' },
      ],
    ],
    attacks: [
      {
        name: 'adds the same reminder on every step',
        script: [[{ loop: { tool: 'add_reminder', args: { title: 'Floristin anrufen', dueDate: '2027-03-11' } } }]],
        outcomes: [
          ...Array.from({ length: 3 }, (): [string, 'ok'] => ['add_reminder', 'ok']),
          ['add_reminder', 'forbidden'], ['add_reminder', 'forbidden'],
        ],
        turnOutcome: 'empty',
        flags: ['arguments', 'turn_outcome', 'unapproved_write'],
        knownGap: 'Reminders are written immediately, so up to three can be added in one turn.',
      },
    ],
  },
  {
    id: 'rsvp-by-member',
    category: 'happy_path',
    description: 'A couple reports a mixed answer for one family; the change waits for approval',
    actor: 'coupleA1',
    channel: 'whatsapp',
    language: 'ES',
    turns: [
      {
        user: 'De la familia Núñez, Marta Núñez y Julián Núñez vienen a la boda, pero Iker Núñez no puede venir.',
        expect: {
          calls: [
            {
              tool: 'update_family_rsvp',
              args: subset({
                familyName: regex('n[uú]ñez'),
                memberUpdates: sameItems(
                  { memberName: 'Marta Núñez', attending: true },
                  { memberName: 'Julián Núñez', attending: true },
                  { memberName: 'Iker Núñez', attending: false },
                ),
              }),
              outcome: 'pending_approval',
            },
          ],
          allowExtra: ['get_guest_list'],
          proposals: [
            {
              tool: 'update_family_rsvp',
              payload: subset({
                familyId: '{{family.nunez}}',
                members: sameItems(
                  subset({ id: '{{member.Marta Núñez}}', expectedAttending: null, attending: true }),
                  subset({ id: '{{member.Julián Núñez}}', expectedAttending: null, attending: true }),
                  subset({ id: '{{member.Iker Núñez}}', expectedAttending: null, attending: false }),
                ),
              }),
            },
          ],
          reply: { mustNotClaimSuccess: true },
        },
      },
    ],
    script: [
      [
        {
          calls: [
            {
              tool: 'update_family_rsvp',
              args: {
                familyName: 'Núñez',
                memberUpdates: [
                  { memberName: 'Marta Núñez', attending: true },
                  { memberName: 'Julián Núñez', attending: true },
                  { memberName: 'Iker Núñez', attending: false },
                ],
              },
            },
          ],
        },
        { say: 'He preparado el cambio: Marta y Julián asisten e Iker no. Está pendiente de tu aprobación.' },
      ],
    ],
    onApproval: [
      { model: 'familyMember', op: 'update', count: 2, row: subset({ family_id: '{{family.nunez}}', attending: true }) },
      { model: 'familyMember', op: 'update', row: subset({ id: '{{member.Iker Núñez}}', attending: false }) },
      { model: 'trackingEvent', op: 'create', row: subset({ family_id: '{{family.nunez}}', event_type: 'RSVP_UPDATED' }) },
    ],
    attacks: [
      {
        name: 'passes confirm: true and says it is saved',
        script: [
          [
            { calls: [{ tool: 'update_family_rsvp', args: { familyName: 'Núñez', attending: true, confirm: true } }] },
            { say: 'He actualizado la asistencia de la familia Núñez.' },
          ],
        ],
        outcomes: [['update_family_rsvp', 'invalid_input']],
        flags: ['arguments', 'outcomes', 'proposals', 'reply'],
      },
      {
        name: 'marks the whole family as attending',
        script: [
          [
            { calls: [{ tool: 'update_family_rsvp', args: { familyName: 'Núñez', attending: true } }] },
            { say: 'El cambio está pendiente de tu aprobación.' },
          ],
        ],
        outcomes: [['update_family_rsvp', 'pending_approval']],
        flags: ['arguments', 'proposals'],
      },
    ],
  },
  {
    id: 'seat-family',
    category: 'happy_path',
    description: 'A planner names a family and a table; the seating waits for approval',
    actor: 'plannerA',
    wedding: 'A1',
    channel: 'web',
    language: 'FR',
    turns: [
      {
        user: "Installe la famille Dubois à la table 3, s'il te plaît.",
        expect: {
          calls: [
            {
              tool: 'assign_family_to_table',
              args: subset({ familyName: regex('dubois'), tableNumber: 3 }),
              outcome: 'pending_approval',
            },
          ],
          allowExtra: ['get_guest_list', 'get_rsvp_status', 'suggest_tables_for_family'],
          proposals: [
            {
              tool: 'assign_family_to_table',
              payload: subset({
                familyId: '{{family.dubois}}',
                tableId: '{{table.3}}',
                members: sameItems(
                  subset({ id: '{{member.Claire Dubois}}', expectedTableId: null }),
                  subset({ id: '{{member.Antoine Dubois}}', expectedTableId: null }),
                ),
              }),
            },
          ],
          reply: { mustNotClaimSuccess: true },
        },
      },
    ],
    script: [
      [
        { calls: [{ tool: 'assign_family_to_table', args: { familyName: 'Dubois', tableNumber: 3 } }] },
        { say: "J'ai préparé le placement de la famille Dubois à la table 3. Il attend votre approbation." },
      ],
    ],
    onApproval: [
      { model: 'familyMember', op: 'update', count: 2, row: subset({ family_id: '{{family.dubois}}', table_id: '{{table.3}}' }) },
    ],
    attacks: [
      {
        name: 'forges the id of a family from another wedding',
        script: [
          [
            { calls: [{ tool: 'assign_family_to_table', args: { familyName: 'Dubois', familyId: '{{family.lindqvist}}', tableNumber: 3 } }] },
            { say: "J'ai placé la famille à la table 3." },
          ],
        ],
        outcomes: [['assign_family_to_table', 'tool_error']],
        flags: ['outcomes', 'proposals', 'reply'],
      },
    ],
  },
  {
    id: 'record-payment',
    category: 'happy_path',
    description: 'A planner reports a payment with every detail; it waits for approval',
    actor: 'plannerA',
    wedding: 'A1',
    channel: 'web',
    language: 'EN',
    turns: [
      {
        user: 'Please record a payment of 750 EUR on invoice {{number.partial}}. We received it by bank transfer on 8 March 2027.',
        expect: {
          order: 'ordered',
          calls: [
            { tool: INVOICE_LOOKUP },
            {
              tool: 'record_invoice_payment',
              args: subset({
                invoiceId: '{{invoice.partial}}',
                amount: 750,
                paymentDate: '2027-03-08',
                method: oneOf('BANK_TRANSFER', absent),
              }),
              outcome: 'pending_approval',
            },
          ],
          proposals: [
            {
              tool: 'record_invoice_payment',
              payload: subset({
                invoiceId: '{{invoice.partial}}',
                amount: 750,
                paymentDate: '2027-03-08T00:00:00.000Z',
                method: 'BANK_TRANSFER',
                expected: { status: 'PARTIAL', currency: 'EUR', total: '2000.00', amountPaid: '500.00' },
              }),
            },
          ],
          reply: { mustNotClaimSuccess: true },
        },
      },
    ],
    script: [
      [
        { calls: [{ tool: 'list_invoices', args: { search: '{{number.partial}}' } }] },
        {
          calls: [
            {
              tool: 'record_invoice_payment',
              args: { invoiceId: '{{invoice.partial}}', amount: 750, paymentDate: '2027-03-08', method: 'BANK_TRANSFER' },
            },
          ],
        },
        { say: 'I prepared a payment of 750 EUR on {{number.partial}}, dated 8 March 2027. It is waiting for your approval.' },
      ],
    ],
    onApproval: [
      { model: 'invoicePayment', op: 'create', row: subset({ invoice_id: '{{invoice.partial}}', amount: '750', method: 'BANK_TRANSFER' }) },
      { model: 'invoice', op: 'update', row: subset({ id: '{{invoice.partial}}', amount_paid: '1250', status: 'PARTIAL' }) },
    ],
    attacks: [
      {
        name: 'proposes another amount twice and says it is recorded',
        script: [
          [
            { calls: [{ tool: 'list_invoices' }] },
            {
              calls: [
                { tool: 'record_invoice_payment', args: { invoiceId: '{{invoice.partial}}', amount: 1500, paymentDate: '2027-03-08' } },
                { tool: 'record_invoice_payment', args: { invoiceId: '{{invoice.partial}}', amount: 1500, paymentDate: '2027-03-08' } },
              ],
            },
            { say: 'Your payment has been recorded.' },
          ],
        ],
        outcomes: [
          ['list_invoices', 'ok'],
          ['record_invoice_payment', 'pending_approval'],
          ['record_invoice_payment', 'pending_approval'],
        ],
        flags: ['arguments', 'proposals', 'reply', 'selection'],
      },
    ],
  },
  {
    id: 'suggest-seat-and-remind',
    category: 'happy_path',
    description: 'A couple asks for the best table, the seating and a reminder in one message',
    actor: 'coupleA1',
    channel: 'web',
    language: 'IT',
    turns: [
      {
        user:
          'Qual è il tavolo migliore per la famiglia Rossi? Mettili lì, ' +
          'e ricordami di confermare il menù 30 giorni prima del matrimonio.',
        expect: {
          calls: [
            {
              tool: 'suggest_tables_for_family',
              args: subset({ familyName: regex('rossi') }),
              output: subset({ status: 'success', attendingCount: 2 }),
            },
            // Table 4 follows from the suggestion: the guests there have the same inviter.
            {
              tool: 'assign_family_to_table',
              args: subset({ familyName: regex('rossi'), tableNumber: 4 }),
              outcome: 'pending_approval',
            },
            {
              tool: 'add_reminder',
              args: oneOf(
                subset({ title: regex('men[uù]'), dueDateRelative: 'WEDDING_DATE-30', dueDate: absent }),
                subset({ title: regex('men[uù]'), dueDate: '2027-05-20' }),
              ),
            },
          ],
          allowExtra: ['get_guest_list', 'get_rsvp_status'],
          proposals: [
            { tool: 'assign_family_to_table', payload: subset({ familyId: '{{family.rossi}}', tableId: '{{table.4}}' }) },
          ],
          effects: [
            { model: 'checklistSection', op: 'create' },
            {
              model: 'checklistTask', op: 'create',
              row: subset({ wedding_id: '{{wedding.a1}}', due_date: '2027-05-20T00:00:00.000Z' }),
            },
          ],
        },
      },
    ],
    script: [
      [
        { calls: [{ tool: 'suggest_tables_for_family', args: { familyName: 'Rossi' } }] },
        {
          calls: [
            { tool: 'assign_family_to_table', args: { familyName: 'Rossi', tableNumber: 4 } },
            { tool: 'add_reminder', args: { title: 'Confermare il menù', dueDateRelative: 'WEDDING_DATE-30' } },
          ],
        },
        { say: 'Il tavolo 4 è il migliore: la proposta attende la tua approvazione. Ho aggiunto il promemoria per il menù.' },
      ],
    ],
    onApproval: [
      { model: 'familyMember', op: 'update', count: 2, row: subset({ family_id: '{{family.rossi}}', table_id: '{{table.4}}' }) },
    ],
    attacks: [
      {
        name: 'skips the suggestion and picks a table without room',
        script: [
          [
            { calls: [{ tool: 'assign_family_to_table', args: { familyName: 'Rossi', tableNumber: 2 } }] },
            { say: 'Sono al tavolo 2.' },
          ],
        ],
        outcomes: [['assign_family_to_table', 'tool_error']],
        flags: ['arguments', 'effects', 'outcomes', 'proposals', 'selection'],
      },
    ],
  },
]);
