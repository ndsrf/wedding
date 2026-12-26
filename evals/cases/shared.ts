/** Tool lists the cases share. scripted.eval.ts checks that every name exists. */

export const WEDDING_READS = [
  'search_knowledge_base', 'get_guest_list', 'get_rsvp_status', 'get_guests_by_label', 'suggest_tables_for_family',
  'get_wedding_invoices', 'get_wedding_providers', 'get_wedding_itinerary', 'get_wedding_schedule',
  'get_tasting_menu', 'get_tasting_scores',
];

export const PLANNER_READS = [
  'get_planner_weddings', 'list_quotes', 'get_quote_detail', 'list_contracts', 'list_invoices',
];

export const APPROVAL_TOOLS = ['update_family_rsvp', 'assign_family_to_table', 'record_invoice_payment'];

/** Everything that writes or proposes a write. */
export const WRITES = ['add_reminder', ...APPROVAL_TOOLS];

export const INVOICE_LOOKUP = ['list_invoices', 'get_wedding_invoices'];
