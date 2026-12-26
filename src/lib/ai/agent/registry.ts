/**
 * NupciBot tool registry
 *
 * The single definition of every tool, and `executeTool`, the single way to run
 * one. The chat (tools.ts), /mcp and /api/mcp all derive from it, so role and
 * scope checks, input validation, timeouts, tracing and error handling are the
 * same on every channel. Business logic lives in tool-handlers.ts.
 *
 * Tenant ids come from ctx, never from the arguments, so a prompt-injected
 * message cannot widen a tool's access. Tools with risk "approval" only create a
 * pending proposal; none of them can apply it.
 */

import { z } from 'zod';
import { retrieveChunks } from '../retrieval';
import {
  handleGetGuestList,
  handleGetRsvpStatus,
  handleGetGuestsByLabel,
  handleUpdateFamilyRsvp,
  handleAssignFamilyToTable,
  handleSuggestTablesForFamily,
  handleAddReminder,
  handleGetWeddingInvoices,
  handleGetWeddingProviders,
  handleGetWeddingItinerary,
  handleGetWeddingSchedule,
  handleGetTastingMenu,
  handleGetTastingScores,
  handleGetPlannerWeddings,
  handleListQuotes,
  handleGetQuoteDetail,
  handleListContracts,
  handleListInvoices,
  handleRecordInvoicePayment,
  type ToolContext,
} from '../tool-handlers';
import { errorClass, traceToolCall } from './tracing';
import type { AgentRole, AgentToolDefinition, ToolCallRecord } from './types';

export type RegisteredTool = AgentToolDefinition<z.ZodType, ToolContext>;

// ============================================================================
// DEFINITIONS
// ============================================================================

const ALL_ROLES: readonly AgentRole[] = ['wedding_admin', 'planner'];
const PLANNER_ONLY: readonly AgentRole[] = ['planner'];

// Shared description fragment for the "familyName" fuzzy-match parameter,
// reused across every family-scoped tool so the matching behavior (and how
// to recover from an ambiguous match) reads identically everywhere.
const FAMILY_NAME_DESC =
  'Matching is a substring match that ignores case and accents (e.g. "smith" matches "The Smith Family", "garcia" ' +
  'matches "García"), so it may match more than one family.';
const FAMILY_ID_DESC =
  'Exact family id to target, bypassing the fuzzy familyName search entirely. ' +
  'Only use this after a previous call to this or another family-scoped tool returned status "ambiguous" — ' +
  'pass the "id" of the specific family the user meant from that response\'s "families" list, ' +
  'together with the same familyName. Omit on the first attempt.';
const APPROVAL_DESC =
  'Calling this changes nothing by itself: it validates the request and creates a pending proposal, returned with ' +
  'status "pending_approval" and a preview. The user approves or rejects it outside this conversation; you cannot ' +
  'apply it, and calling the tool again does not apply it either. Tell the user what the preview says and that it ' +
  'is waiting for their approval. ';

const text = (max: number) => z.string().trim().min(1).max(max);

function defineTool<S extends z.ZodType>(def: AgentToolDefinition<S, ToolContext>): RegisteredTool {
  return def as unknown as RegisteredTool;
}

export const TOOLS: readonly RegisteredTool[] = [
  defineTool({
    name: 'search_knowledge_base',
    description:
      'Searches the Nupci platform documentation and this wedding\'s knowledge base (uploaded wedding documents, ' +
      'the planner\'s "ways of working" notes, and platform user-manual articles) using semantic similarity, and ' +
      'returns up to 5 relevant text passages. MANDATORY before answering any question about how a platform feature ' +
      'works, where to find something in the UI, or a business workflow (quotes, contracts, invoices, providers, ' +
      'invitations, seating, tasting menus, etc.) — never answer those from general knowledge, since the platform\'s ' +
      'exact terminology, page paths, and behavior are versioned in this knowledge base and can change. ' +
      'Do NOT use it for live/transactional data such as this wedding\'s actual guest list, RSVP counts, invoices, or ' +
      'providers — use the dedicated data tools for those instead. Each result includes the source document name ' +
      'and, for platform-manual sources, a clickable deep link (fullUrl) that should be surfaced to the user. ' +
      'Returns an empty array if nothing relevant is found — in that case, try again once with a broader or ' +
      'rephrased query before giving up.',
    inputSchema: z.strictObject({
      query: text(500).describe(
        'A focused search query, in English or Spanish, describing the specific feature, workflow, or topic to ' +
        'look up (e.g. "how to create a quote", "digital signatures", "guest rsvp cutoff date"). ' +
        'Prefer a short natural-language phrase over a single keyword — it is embedded and matched by semantic ' +
        'similarity, not exact text search.',
      ),
    }),
    roles: ALL_ROLES,
    scope: 'planner',
    risk: 'read',
    redaction: { input: { query: 'count' }, output: { '': 'count' } },
    execute: async (ctx, { query }) => {
      const chunks = await retrieveChunks({
        query,
        weddingId: ctx.weddingId,
        plannerId: ctx.plannerId,
        role: ctx.role,
      });
      return chunks.map((c) => ({
        content: c.content,
        sourceName: c.sourceName,
        // SYSTEM_MANUAL docs (e.g. platform docs) should surface a
        // clickable URL in the References section of the chat reply.
        fullUrl: c.fullUrl,
        weddingProviderId: c.weddingProviderId,
        paymentId: c.paymentId,
        locationId: c.locationId,
      }));
    },
  }),

  defineTool({
    name: 'get_guest_list',
    description:
      'Returns every guest family for the current wedding as a list of per-family summaries: family name, preferred ' +
      'contact channel, total member count, and a breakdown of attending / not-attending / pending members. Use this ' +
      'when the user asks to see, browse, or count guests or families (e.g. "who is coming?", "how many families ' +
      'haven\'t responded?", "list the guests"). This tool takes no parameters and always returns the full list — it ' +
      'does not filter or search by name (use get_guests_by_label to filter by label, or update_family_rsvp\'s fuzzy ' +
      'match when acting on one specific family). It does NOT include per-member names, seating/table assignments, ' +
      'dietary restrictions, or contact details — those are not returned by this tool.',
    inputSchema: z.strictObject({}),
    roles: ALL_ROLES,
    scope: 'wedding',
    risk: 'read',
    redaction: { output: { '': 'count' } },
    execute: (ctx) => handleGetGuestList(ctx),
  }),

  defineTool({
    name: 'get_rsvp_status',
    description:
      'Returns aggregate RSVP statistics for the current wedding only: total families, how many have submitted an ' +
      'RSVP, how many are still pending, total attending/not-attending people, and the completion percentage. Use ' +
      'this for high-level questions like "what\'s our RSVP completion rate?" or "how many people are coming?" — it ' +
      'is faster and more direct than fetching the full guest list with get_guest_list and computing totals ' +
      'yourself. Takes no parameters. Does not break results down by individual family; use get_guest_list when the ' +
      'user needs the per-family detail.',
    inputSchema: z.strictObject({}),
    roles: ALL_ROLES,
    scope: 'wedding',
    risk: 'read',
    redaction: {
      output: {
        totalFamilies: 'safe', totalPeople: 'safe', submitted: 'safe', pending: 'safe',
        attending: 'safe', notAttending: 'safe', pendingPeople: 'safe', completionPct: 'safe',
      },
    },
    execute: (ctx) => handleGetRsvpStatus(ctx),
  }),

  defineTool({
    name: 'get_guests_by_label',
    description:
      'Returns guest families for the current wedding that carry a specific label (labels are admin-defined tags ' +
      'such as "VIP", "Bride\'s side", or "Needs transport" — visible in the Guest Management page). Includes ' +
      'per-family attending/not-attending/pending breakdowns and an aggregate total across all matching families. ' +
      'Use this when the user asks about a specific subgroup of guests by label/tag, e.g. "how many VIP guests are ' +
      'confirmed?". If the label name does not exist or matches no families, returns zero families rather than an ' +
      'error — double-check the spelling with the user if that happens unexpectedly.',
    inputSchema: z.strictObject({
      labelName: text(100).describe('The exact label name to filter by (case-insensitive), as defined in the Guest Management page.'),
    }),
    roles: ALL_ROLES,
    scope: 'wedding',
    risk: 'read',
    redaction: { output: { totalFamilies: 'safe', totalPeople: 'safe' } },
    execute: handleGetGuestsByLabel,
  }),

  defineTool({
    name: 'update_family_rsvp',
    description:
      'Proposes a change to RSVP attendance (attending / not attending) for a family or for specific named members ' +
      'within a family in the current wedding\'s guest list. Only call it when the user is explicitly reporting or ' +
      'changing an RSVP, never speculatively. ' + APPROVAL_DESC +
      'The RSVP of a guest who is seated at a table cannot be changed: the tool returns an error naming them and ' +
      'their table, and the user has to remove them from the table first. ' +
      'Choosing the right parameters matters: ' +
      '(1) If specific member names are mentioned (e.g. "John is coming but Elena is not"), you MUST use ' +
      'memberUpdates — never set the top-level attending flag for individual-level requests, or the change will ' +
      'cover every member. ' +
      '(2) Only set the top-level attending flag when the whole family is referred to without naming individuals ' +
      '(e.g. "the Smith family is coming"). ' +
      '(3) You may combine both: memberUpdates for named members, plus attending as the default for every other ' +
      'member of that family not listed in memberUpdates. ' +
      'If the familyName matches more than one family, the tool returns status "ambiguous" with a list of ' +
      'candidates (each including an id) instead of a proposal — list them for the user, then re-call this tool ' +
      'with the same familyName plus the chosen family\'s id in familyId once they clarify.',
    inputSchema: z.strictObject({
      familyName: text(200).describe(`The name of the family to update. ${FAMILY_NAME_DESC}`),
      familyId: z.string().max(64).optional().describe(FAMILY_ID_DESC),
      attending: z.boolean().optional().describe(
        'Whole-family default: set ONLY when no specific member names are mentioned. ' +
        'When combined with memberUpdates this becomes the fallback for members not listed in memberUpdates. ' +
        'Omit entirely if every named member is already covered by memberUpdates.',
      ),
      memberUpdates: z
        .array(
          z.strictObject({
            memberName: text(200).describe(
              'The name of the individual family member. Case and accents are ignored, and a first name or other ' +
              'whole word of the name is enough if only one member has it.',
            ),
            attending: z.boolean().describe('Whether this specific member is attending (true) or not (false).'),
          }),
        )
        .max(50)
        .optional()
        .describe(
          'REQUIRED whenever specific member names are mentioned in the request. ' +
          'List every named member with their individual attending status. Members not in this list are left ' +
          'unchanged unless the top-level attending flag is also provided as a fallback.',
        ),
    }),
    roles: ALL_ROLES,
    scope: 'wedding',
    risk: 'approval',
    redaction: {
      input: { familyId: 'hash', attending: 'safe', memberUpdates: 'count' },
      output: { status: 'safe', proposalId: 'hash', 'preview.changes': 'count', 'preview.warnings': 'count' },
    },
    execute: handleUpdateFamilyRsvp,
  }),

  defineTool({
    name: 'assign_family_to_table',
    description:
      'Proposes seating the attending members of a family at a specific numbered table for the current wedding. Only ' +
      'members whose RSVP status is "attending" are eligible (pending/not-attending members are silently skipped, so ' +
      're-run get_rsvp_status first if unsure). ' + APPROVAL_DESC +
      'Members who already have a table are moved from it, so this also works to move a family. Fails with an error ' +
      'if the table does not have enough free seats — check the returned capacity/occupancy numbers, or call ' +
      'suggest_tables_for_family first to find a table that fits. If familyName matches more than one family, ' +
      'returns status "ambiguous" with candidate ids instead of a proposal; re-call with familyId set to the chosen ' +
      'family\'s id.',
    inputSchema: z.strictObject({
      familyName: text(200).describe(`The name of the family to seat. ${FAMILY_NAME_DESC}`),
      familyId: z.string().max(64).optional().describe(FAMILY_ID_DESC),
      tableNumber: z.number().int().min(0).max(9999).describe('The table number to assign the family to, as shown in the seating plan.'),
      memberNames: z.array(text(200)).max(50).optional().describe(
        'Specific attending member names to assign to this table. If omitted, ALL attending members of the ' +
        'family are assigned — only pass this when the request explicitly splits the family across tables.',
      ),
    }),
    roles: ALL_ROLES,
    scope: 'wedding',
    risk: 'approval',
    redaction: {
      input: { familyId: 'hash', tableNumber: 'safe', memberNames: 'count' },
      output: { status: 'safe', proposalId: 'hash', 'preview.changes': 'count', 'preview.warnings': 'count' },
    },
    execute: handleAssignFamilyToTable,
  }),

  defineTool({
    name: 'suggest_tables_for_family',
    description:
      'Recommends the best table(s) for an already-attending family to sit at, without making any changes — this is ' +
      'a read-only lookup tool, unlike assign_family_to_table, and needs no approval. Only tables with enough ' +
      'free seats for ALL of the family\'s attending members are considered. Remaining candidates are ranked by, in ' +
      'order: (1) how many guests already seated there share the same invited_by_admin_id as this family (i.e. were ' +
      'invited by the same person/side), then (2) closest average age to the family\'s attending members (only when ' +
      'age data exists for both sides), then (3) most available seats as a tiebreaker. Use this before ' +
      'assign_family_to_table when the user asks where to seat a family rather than naming a specific table ' +
      'themselves. Returns status "no_space" if no table has enough free capacity, or "ambiguous" (with candidate ' +
      'family ids) if familyName matches more than one family — re-call with familyId in that case.',
    inputSchema: z.strictObject({
      familyName: text(200).describe(`The name of the family to find a table for. ${FAMILY_NAME_DESC}`),
      familyId: z.string().max(64).optional().describe(FAMILY_ID_DESC),
      topN: z.number().int().min(1).max(20).default(3).describe('How many ranked table suggestions to return, best match first (default 3).'),
    }),
    roles: ALL_ROLES,
    scope: 'wedding',
    risk: 'read',
    redaction: {
      input: { familyId: 'hash', topN: 'safe' },
      output: { status: 'safe', attendingCount: 'safe', suggestions: 'count' },
    },
    execute: handleSuggestTablesForFamily,
  }),

  defineTool({
    name: 'add_reminder',
    description:
      'Adds a new task to the current wedding\'s checklist, under a language-appropriate "Reminders" section ' +
      '(created automatically the first time this is called). Use this whenever the user asks to be reminded of ' +
      'something or wants a follow-up task tracked (e.g. "remind me to book the florist next week", "add a task to ' +
      'confirm the menu 2 months before the wedding"). Provide the due date as EITHER dueDate (an absolute date you ' +
      'have already resolved, e.g. from "tomorrow" or "next Friday") OR dueDateRelative (anchored to the wedding ' +
      'date itself, e.g. "2 months before the wedding") — never both; if both are given, dueDate takes precedence ' +
      'and dueDateRelative is ignored. Omit both only if no due date was mentioned at all. This tool always creates ' +
      'a new task; it cannot edit or complete an existing one. At most 3 reminders can be added per user message.',
    inputSchema: z.strictObject({
      title: text(200).describe('A short, actionable title for the reminder or task (e.g. "Book the florist").'),
      description: z.string().max(2000).optional().describe('Optional additional detail or context about the task.'),
      dueDate: z.iso.date().optional().describe(
        'An absolute due date in YYYY-MM-DD format, already resolved from any relative phrase the user used ' +
        '(e.g. "tomorrow" or "next Monday") using today\'s date. Takes precedence over dueDateRelative if both are set.',
      ),
      dueDateRelative: z
        .string()
        .regex(/^WEDDING_DATE(?:[+-]\d{1,4})?$/, 'Use the format WEDDING_DATE-<days> or WEDDING_DATE+<days>')
        .optional()
        .describe(
          'A due date expressed relative to the wedding date, in the exact format "WEDDING_DATE[+-]<days>" ' +
          '(e.g. "WEDDING_DATE-60" for 2 months before the wedding, "WEDDING_DATE-7" for 1 week before). ' +
          'Ignored if dueDate is also provided.',
        ),
    }),
    roles: ALL_ROLES,
    scope: 'wedding',
    risk: 'low_write',
    maxPerTurn: 3,
    redaction: {
      input: { title: 'count', description: 'count', dueDate: 'safe', dueDateRelative: 'safe' },
      output: { status: 'safe', 'task.id': 'hash' },
    },
    execute: handleAddReminder,
  }),

  defineTool({
    name: 'get_wedding_invoices',
    description:
      'Returns every invoice linked to the current wedding (via its originating quote or contract), each with its ' +
      'status, total amount, amount paid, outstanding balance, and line-item/payment counts. Use this for questions ' +
      'about billing or payment status for THIS wedding specifically, e.g. "how much do they still owe?" or "is the ' +
      'deposit invoice paid?". Read-only — it cannot record payments (planners can use record_invoice_payment for ' +
      'that) or create/modify invoices. Scoped to the current wedding only; planners asking about invoices across ' +
      'their whole business should use list_invoices instead.',
    inputSchema: z.strictObject({}),
    roles: ALL_ROLES,
    scope: 'wedding',
    risk: 'read',
    redaction: { output: { '': 'count' } },
    execute: (ctx) => handleGetWeddingInvoices(ctx),
  }),

  defineTool({
    name: 'get_wedding_providers',
    description:
      'Returns every vendor/provider (venue, catering, photography, music, etc.) assigned to the current wedding, ' +
      'each with its category, agreed price, amount already paid, outstanding balance, and contact info (phone/email). ' +
      'Use this when the user asks about vendors for this wedding, e.g. "who is our photographer?" or "how much do we ' +
      'still owe the caterer?". Read-only — it cannot assign a new provider, edit contact details, or record a ' +
      'payment. Scoped to the current wedding only.',
    inputSchema: z.strictObject({}),
    roles: ALL_ROLES,
    scope: 'wedding',
    risk: 'read',
    redaction: { output: { '': 'count' } },
    execute: (ctx) => handleGetWeddingProviders(ctx),
  }),

  defineTool({
    name: 'get_wedding_itinerary',
    description:
      'Returns the current wedding\'s public-facing itinerary: an ordered list of items (e.g. ceremony, cocktail ' +
      'hour, reception) each with its type, local date/time, notes, and location (name, address, map/website links). ' +
      'Use this when the user asks "what time does X start" or "where is the ceremony" for this wedding. Read-only. ' +
      'Returns status "no_itinerary" if none has been set up yet — in that case say so rather than guessing times.',
    inputSchema: z.strictObject({}),
    roles: ALL_ROLES,
    scope: 'wedding',
    risk: 'read',
    redaction: { output: { status: 'safe', itemCount: 'safe' } },
    execute: (ctx) => handleGetWeddingItinerary(ctx),
  }),

  defineTool({
    name: 'get_wedding_schedule',
    description:
      'Returns the current wedding\'s detailed run-of-show schedule: named time blocks (which may run in parallel), ' +
      'each containing ordered stages with calculated start/end times, durations, notes, and the assigned provider ' +
      '(name, category, contact) if any. This is the operational/vendor-facing timeline, more granular than ' +
      'get_wedding_itinerary — use get_wedding_itinerary instead for a couple/guest-facing summary of just the main ' +
      'events. Read-only. Returns status "no_schedule" if none has been created yet.',
    inputSchema: z.strictObject({}),
    roles: ALL_ROLES,
    scope: 'wedding',
    risk: 'read',
    redaction: { output: { status: 'safe', blocks: 'count' } },
    execute: (ctx) => handleGetWeddingSchedule(ctx),
  }),

  defineTool({
    name: 'get_tasting_menu',
    description:
      'Returns the current wedding\'s tasting menu round(s): title, description, tasting date, status, participant ' +
      'count, and each menu\'s sections with their dishes (name, description, whether selected as the final choice). ' +
      'Does NOT include the numeric scores participants gave each dish — use get_tasting_scores for that. Read-only. ' +
      'Returns status "no_menu" if no tasting menu has been created yet.',
    inputSchema: z.strictObject({}),
    roles: ALL_ROLES,
    scope: 'wedding',
    risk: 'read',
    redaction: { output: { '': 'count', status: 'safe' } },
    execute: (ctx) => handleGetTastingMenu(ctx),
  }),

  defineTool({
    name: 'get_tasting_scores',
    description:
      'Returns the current wedding\'s tasting menu results: for each dish, its average score (1-10), number of ' +
      'responses, and every individual participant\'s score and notes, plus an overall average score per round. Use ' +
      'this when the user asks which dishes scored best, or wants to see participant feedback. Read-only. Returns ' +
      'status "no_menu" if no tasting menu matches (e.g. an invalid roundNumber was given).',
    inputSchema: z.strictObject({
      roundNumber: z.number().int().min(0).max(9999).optional().describe('Restrict results to a specific tasting round number. Omit to return scores for every round.'),
    }),
    roles: ALL_ROLES,
    scope: 'wedding',
    risk: 'read',
    redaction: { input: { roundNumber: 'safe' }, output: { '': 'count', status: 'safe' } },
    execute: handleGetTastingScores,
  }),

  defineTool({
    name: 'get_planner_weddings',
    description:
      'Lists every wedding managed by the current planner, each with its couple names, wedding date, total family ' +
      'count, and RSVP completion percentage. Use this for portfolio-level questions like "which of my weddings ' +
      'still have low RSVP completion?" or "what\'s coming up next?". Takes no parameters and always returns ALL of ' +
      'the planner\'s weddings — it does not filter by date range or status.',
    inputSchema: z.strictObject({}),
    roles: PLANNER_ONLY,
    scope: 'planner',
    risk: 'read',
    redaction: { output: { '': 'count' } },
    execute: (ctx) => handleGetPlannerWeddings(ctx),
  }),

  defineTool({
    name: 'list_quotes',
    description:
      'Lists quotes across the planner\'s whole business (not limited to one wedding), each with couple names, ' +
      'customer, status, event date, total, currency, and expiry date. Use this for questions like "what quotes are ' +
      'still pending?" or "show me quotes for the Garcia family". Follow up with get_quote_detail (using the ' +
      'returned id) when the user needs line-item detail on one specific quote. Read-only.',
    inputSchema: z.strictObject({
      status: z.enum(['DRAFT', 'SENT', 'ACCEPTED', 'REJECTED', 'EXPIRED']).optional().describe('Filter to quotes with this exact status. Omit to return quotes in any status.'),
      search: z.string().max(200).optional().describe('Free-text filter matched (case-insensitive, substring) against couple names or customer name.'),
    }),
    roles: PLANNER_ONLY,
    scope: 'planner',
    risk: 'read',
    redaction: { input: { status: 'safe', search: 'count' }, output: { count: 'safe' } },
    execute: handleListQuotes,
  }),

  defineTool({
    name: 'get_quote_detail',
    description:
      'Returns full detail for one specific quote by id: customer contact, status, event date/location, notes, ' +
      'subtotal, discount, tax rate, total, expiry date, and every line item (name, description, quantity, unit ' +
      'price, total). Get the quoteId from list_quotes first — this tool has no name/search lookup of its own. ' +
      'Read-only. Returns an error if the id does not exist or does not belong to this planner.',
    inputSchema: z.strictObject({
      quoteId: text(64).describe('The exact quote id, as returned by list_quotes.'),
    }),
    roles: PLANNER_ONLY,
    scope: 'planner',
    risk: 'read',
    redaction: { input: { quoteId: 'hash' }, output: { status: 'safe', lineItems: 'count' } },
    execute: handleGetQuoteDetail,
  }),

  defineTool({
    name: 'list_contracts',
    description:
      'Lists contracts across the planner\'s whole business, each with title, customer, linked quote\'s couple ' +
      'names/total, status, signer name/email, and signed date. Use this for questions like "which contracts are ' +
      'still awaiting signature?". Read-only — does not return the contract\'s full text/body, only this summary ' +
      'metadata.',
    inputSchema: z.strictObject({
      status: z.enum(['DRAFT', 'SHARED', 'SIGNING', 'SIGNED', 'CANCELLED']).optional().describe('Filter to contracts with this exact status. Omit to return contracts in any status.'),
      search: z.string().max(200).optional().describe('Free-text filter matched (case-insensitive, substring) against title, customer name, or signer name.'),
    }),
    roles: PLANNER_ONLY,
    scope: 'planner',
    risk: 'read',
    redaction: { input: { status: 'safe', search: 'count' }, output: { count: 'safe' } },
    execute: handleListContracts,
  }),

  defineTool({
    name: 'list_invoices',
    description:
      'Lists invoices across the planner\'s ENTIRE business (every wedding), each with invoice number, type, ' +
      'customer, couple names, status, total, amount paid, outstanding, issue date, and due date — plus a ' +
      'totalCollected figure summed across all issued/partial/paid invoices returned. For invoices scoped to just ' +
      'the wedding currently in context, use get_wedding_invoices instead, which is simpler and doesn\'t require a ' +
      'planner role. Read-only.',
    inputSchema: z.strictObject({
      status: z.enum(['DRAFT', 'ISSUED', 'PARTIAL', 'PAID', 'OVERDUE', 'CANCELLED']).optional().describe('Filter to invoices with this exact status. Omit to return invoices in any status.'),
      search: z.string().max(200).optional().describe('Free-text filter matched (case-insensitive, substring) against invoice number, customer name, or couple names.'),
    }),
    roles: PLANNER_ONLY,
    scope: 'planner',
    risk: 'read',
    redaction: { input: { status: 'safe', search: 'count' }, output: { count: 'safe' } },
    execute: handleListInvoices,
  }),

  defineTool({
    name: 'record_invoice_payment',
    description:
      'Proposes recording a payment against one invoice, which updates its status (to PARTIAL or PAID) — a genuine ' +
      'financial transaction, not a note or a draft. Get the invoiceId from list_invoices or get_wedding_invoices ' +
      'first. ' + APPROVAL_DESC +
      'The invoice must belong to this planner and must not be cancelled. Only call this when the user has stated ' +
      'the amount and the date — never guess either, and never call it speculatively.',
    inputSchema: z.strictObject({
      invoiceId: text(64).describe('The exact invoice id to record the payment against.'),
      amount: z
        .number()
        .positive()
        .max(99999999.99)
        // Not multipleOf(0.01): JSON Schema validators in MCP clients reject 19.99 against it.
        .refine((n) => Number(n.toFixed(2)) === n, 'Use at most 2 decimals')
        .describe('The payment amount, in the invoice\'s own currency, as a positive number with at most 2 decimals.'),
      paymentDate: z.iso.date().describe('The date the payment was made/received, in YYYY-MM-DD format.'),
      method: z
        .enum(['CASH', 'BANK_TRANSFER', 'PAYPAL', 'BIZUM', 'REVOLUT', 'OTHER'])
        .optional()
        .describe('How the payment was made. Defaults to BANK_TRANSFER if omitted.'),
      reference: z.string().max(200).optional().describe('Optional free-text payment reference/note (e.g. a transfer reference number).'),
    }),
    roles: PLANNER_ONLY,
    scope: 'planner',
    risk: 'approval',
    redaction: {
      input: { invoiceId: 'hash', paymentDate: 'safe', method: 'safe' },
      output: { status: 'safe', proposalId: 'hash', 'preview.changes': 'count', 'preview.warnings': 'count' },
    },
    execute: handleRecordInvoicePayment,
  }),
];

const TOOLS_BY_NAME = new Map(TOOLS.map((def) => [def.name, def]));

export function getTool(name: string): RegisteredTool | undefined {
  return TOOLS_BY_NAME.get(name);
}

export function toolsForRole(role: AgentRole): RegisteredTool[] {
  return TOOLS.filter((def) => def.roles.includes(role));
}

export type ToolJsonSchema = Record<string, unknown> & { type: 'object' };

export function toolInputJsonSchema(def: RegisteredTool): ToolJsonSchema {
  const schema = z.toJSONSchema(def.inputSchema, { target: 'draft-7', io: 'input' });
  delete schema.$schema;
  return schema as ToolJsonSchema;
}

// ============================================================================
// EXECUTION
// ============================================================================

const TOOL_TIMEOUT_MS = 10_000;

export interface ToolExecution {
  outcome: ToolCallRecord['outcome'] | 'unknown_tool';
  /** Safe to show to the model or an API client. Failures are `{ error: string }`. */
  output: unknown;
}

export interface ExecuteToolOptions {
  /** Receives one record per call to a known tool. */
  collector?: ToolCallRecord[];
  /** Aborting stops the wait, not a write that already reached the database. */
  signal?: AbortSignal;
  timeoutMs?: number;
  /** Uses per tool in this chat turn. Share one map between its calls to enforce maxPerTurn. */
  turnUses?: Map<string, number>;
  /** Called right before the handler runs, i.e. once every check has passed. */
  onExecute?: (def: RegisteredTool) => void;
}

/** A call refused before the handler ran. The message is safe to return. */
class ToolRefusedError extends Error {
  constructor(readonly outcome: 'forbidden' | 'invalid_input', message: string) {
    super(message);
  }
}
class ToolTimeoutError extends Error {}

// plannerId is not proof of being a planner (couples carry it too), hence the
// role check first.
function assertAllowed(def: RegisteredTool, ctx: ToolContext): void {
  if (!def.roles.includes(ctx.role) || (def.scope === 'planner' && ctx.role === 'planner' && !ctx.plannerId)) {
    throw new ToolRefusedError('forbidden', 'No planner context available');
  }
  if (def.scope === 'wedding' && !ctx.weddingId) {
    throw new ToolRefusedError('forbidden', 'No wedding context available');
  }
}

/** Counted before the handler starts, so parallel calls cannot slip past the limit. */
function claimTurnUse(def: RegisteredTool, uses: Map<string, number> | undefined): void {
  if (!uses || def.maxPerTurn === undefined) return;
  const used = uses.get(def.name) ?? 0;
  if (used >= def.maxPerTurn) {
    throw new ToolRefusedError(
      'forbidden',
      `Nothing was done: ${def.name} can be used at most ${def.maxPerTurn} times per user message. ` +
        'Tell the user what was not added and that they can ask for it in another message.',
    );
  }
  uses.set(def.name, used + 1);
}

function parseInput(def: RegisteredTool, rawInput: unknown): unknown {
  const parsed = def.inputSchema.safeParse(rawInput ?? {});
  if (parsed.success) return parsed.data;
  const issues = parsed.error.issues
    .slice(0, 5)
    .map((issue) => (issue.path.length > 0 ? `${issue.path.join('.')}: ${issue.message}` : issue.message));
  throw new ToolRefusedError('invalid_input', `Invalid arguments: ${issues.join('; ')}`);
}

const TRANSIENT_CODES = new Set([
  'P1001', 'P1002', 'P1008', 'P1017', 'P2024',
  'ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'EPIPE',
]);

function isTransient(err: unknown): boolean {
  const { code, cause } = (err ?? {}) as { code?: unknown; cause?: { code?: unknown } };
  return [code, cause?.code].some((c) => typeof c === 'string' && TRANSIENT_CODES.has(c));
}

async function runHandler(def: RegisteredTool, ctx: ToolContext, input: unknown, signal: AbortSignal): Promise<unknown> {
  try {
    return await def.execute(ctx, input);
  } catch (err) {
    if (def.risk !== 'read' || signal.aborted || !isTransient(err)) throw err;
    return def.execute(ctx, input);
  }
}

async function runWithDeadline(
  def: RegisteredTool,
  ctx: ToolContext,
  input: unknown,
  { signal: callerSignal, timeoutMs = TOOL_TIMEOUT_MS, onExecute }: ExecuteToolOptions,
): Promise<unknown> {
  const controller = new AbortController();
  const abort = () => controller.abort();
  const timer = setTimeout(abort, timeoutMs);
  callerSignal?.addEventListener('abort', abort, { once: true });
  try {
    if (callerSignal?.aborted) throw new ToolTimeoutError();
    const aborted = new Promise<never>((_resolve, reject) => {
      controller.signal.addEventListener('abort', () => reject(new ToolTimeoutError()), { once: true });
    });
    onExecute?.(def);
    return await Promise.race([runHandler(def, ctx, input, controller.signal), aborted]);
  } finally {
    clearTimeout(timer);
    callerSignal?.removeEventListener('abort', abort);
  }
}

function safeFailureMessage(def: RegisteredTool, err: unknown): string {
  if (def.risk === 'low_write') {
    return 'The operation failed and it is not known whether anything was saved. Check the current data before trying again.';
  }
  return err instanceof ToolTimeoutError ? 'The tool took too long to respond' : 'The tool failed to run';
}

function outcomeOf(output: unknown): 'ok' | 'tool_error' | 'pending_approval' {
  const { status, error } = (output ?? {}) as { status?: unknown; error?: unknown };
  if (status === 'pending_approval') return 'pending_approval';
  return typeof error === 'string' ? 'tool_error' : 'ok';
}

/** Never throws: every failure is an outcome plus a message that is safe to expose. */
export async function executeTool(
  name: string,
  ctx: ToolContext,
  rawInput: unknown,
  options: ExecuteToolOptions = {},
): Promise<ToolExecution> {
  const def = getTool(name);
  if (!def) return { outcome: 'unknown_tool', output: { error: `Unknown tool: ${name}` } };

  const startedAt = Date.now();
  let input = rawInput;
  let result: { outcome: ToolCallRecord['outcome']; output: unknown };
  try {
    let refusal: ToolRefusedError | undefined;
    try {
      assertAllowed(def, ctx);
      input = parseInput(def, rawInput);
      claimTurnUse(def, options.turnUses);
    } catch (err) {
      if (!(err instanceof ToolRefusedError)) throw err;
      refusal = err;
    }
    // Unvalidated input is withheld from the trace: the redaction policy assumes
    // the schema holds, so a "safe" key could otherwise carry free text.
    const output = await traceToolCall(def, refusal ? undefined : input, async () => {
      if (refusal) throw refusal;
      return runWithDeadline(def, ctx, input, options);
    });
    result = { outcome: outcomeOf(output), output };
    // The handler turned it down without writing, so a corrected call may still go through.
    if (result.outcome === 'tool_error' && options.turnUses?.has(name)) {
      options.turnUses.set(name, options.turnUses.get(name)! - 1);
    }
  } catch (err) {
    if (err instanceof ToolRefusedError) {
      result = { outcome: err.outcome, output: { error: err.message } };
    } else {
      // The message may quote tenant data, so only the class is logged.
      console.error(`[TOOLS] ${name} failed: ${errorClass(err)}`);
      result = { outcome: 'exception', output: { error: safeFailureMessage(def, err) } };
    }
  }

  options.collector?.push({ toolName: name, input, ...result, durationMs: Date.now() - startedAt });
  return result;
}
