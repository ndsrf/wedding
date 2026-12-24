/**
 * Shared contracts for the NupciBot agent. Types only: the registry, runner,
 * tracing and proposal service all build on these.
 * Design: docs/specs/nupcibot-agentic-upgrade.md
 */

import type { z } from 'zod';

export type AgentRole = 'wedding_admin' | 'planner';
export type AgentChannel = 'web' | 'whatsapp' | 'mcp';

/** Who is calling and from where. Built from server-verified data only, never from model output. */
export interface AgentActor {
  /** Session user id, WeddingAdmin id (WhatsApp), or `apikey:<id>` (MCP). */
  id: string;
  channel: AgentChannel;
  /** Client-generated grouping id. Never used for authorization. */
  conversationId?: string;
}

/**
 * read      runs immediately
 * low_write writes immediately (reversible, low impact)
 * approval  only ever creates a proposal; a human commits it outside the LLM
 */
export type ToolRisk = 'read' | 'low_write' | 'approval';

/**
 * Which parts of a payload may appear in traces. Default is deny: a key that is
 * not listed is dropped. `safe` keeps the value, `hash` keeps a keyed hash,
 * `count` keeps only an array's length or a string's length.
 * Keys are dot paths; array elements are addressed with `[]` (`families[].id`).
 */
export type RedactionRule = 'safe' | 'hash' | 'count';
export interface RedactionPolicy {
  input?: Record<string, RedactionRule>;
  output?: Record<string, RedactionRule>;
}

/** What an approval tool returns to the model. Deliberately has no confirmation code or commit hint. */
export interface PendingApprovalResult {
  status: 'pending_approval';
  proposalId: string;
  preview: ProposalPreview;
  expiresAt: string;
  message: string;
}

/**
 * A previewed value, free of any language. Plain strings are proper names,
 * free text, or rows stored before previews were localizable.
 */
export type PreviewValue =
  | string
  | { type: 'attendance'; value: 'yes' | 'no' | 'pending' }
  | { type: 'table'; number: number }
  | { type: 'money'; amount: string; currency: string }
  | { type: 'date'; value: string } // YYYY-MM-DD
  | { type: 'payment_method'; value: string };

export type PreviewFieldKey = 'payment' | 'payment_date' | 'method' | 'reference' | 'outstanding';

export type PreviewWarning =
  | { code: 'members_not_found' | 'members_not_seatable'; names: string[] }
  | { code: 'overpayment'; amount: string; currency: string };

/** Description of the change. Channels render it with localizePreview(). */
export interface ProposalPreview {
  /** Tool name; channels use it to pick a localized title. */
  kind: string;
  /** What is being changed, e.g. a family or invoice number. */
  subject: string;
  /** `label` is a person's name, or an English field name that `labelKey` translates. */
  changes: Array<{ label: string; labelKey?: PreviewFieldKey; from?: PreviewValue | null; to: PreviewValue }>;
  warnings?: Array<PreviewWarning | string>;
}

export interface AgentToolDefinition<S extends z.ZodType = z.ZodType, Ctx = unknown> {
  name: string;
  description: string;
  inputSchema: S;
  roles: readonly AgentRole[];
  /** Whether the tool needs a wedding in context. */
  scope: 'wedding' | 'planner';
  risk: ToolRisk;
  /** How often it may take effect in one chat turn. For writes that nobody approves. */
  maxPerTurn?: number;
  redaction: RedactionPolicy;
  execute: (ctx: Ctx, input: z.output<S>) => Promise<unknown>;
}

/** One executed (or refused) tool call, as evals and channels see it. */
export interface ToolCallRecord {
  toolName: string;
  input: unknown;
  output?: unknown;
  outcome: 'ok' | 'tool_error' | 'invalid_input' | 'forbidden' | 'pending_approval' | 'exception';
  durationMs: number;
}
