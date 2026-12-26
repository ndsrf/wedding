/**
 * NupciBot proposals — types shared by the service, the executors and the
 * channels (web, WhatsApp, MCP) that let a human decide.
 */

import type { AgentProposalStatus, Prisma } from '@prisma/client';
import type { z } from 'zod';
import type { AgentChannel, AgentRole, ProposalPreview } from '@/lib/ai/agent/types';

/** The human deciding on a proposal. Built from server-verified data only. */
export interface ProposalDecider {
  id: string;
  role: AgentRole;
  /** Required for wedding_admin; ignored for planners, whose access is checked in the database. */
  weddingId?: string;
  /** Required for planner. Couples carry it too, so it is only read when role is "planner". */
  plannerId?: string;
  channel: AgentChannel;
}

export type ProposalResult = Record<string, unknown>;

/** `not_found` also covers "not allowed", so callers cannot probe for other tenants' proposals. */
export type DecisionResult =
  | { status: 'not_found' }
  /** `result` is null once the 90-day retention has erased it. */
  | { status: 'executed'; proposalId: string; result: ProposalResult | null; alreadyDecided: boolean }
  | { status: 'rejected'; proposalId: string; alreadyDecided: boolean }
  | { status: 'expired'; proposalId: string }
  | { status: 'stale'; proposalId: string; reason: string | null }
  | { status: 'failed'; proposalId: string }
  /** decideByCode only: no pending proposal has this code. */
  | { status: 'invalid_code'; attemptsLeft: number }
  /** decideByCode only: too many wrong codes; the pending proposals can no longer be decided by code. */
  | { status: 'locked' };

export interface ProposalView {
  id: string;
  toolName: string;
  /** Overdue proposals read as EXPIRED even before the cleanup job marks them. */
  status: AgentProposalStatus;
  channel: AgentChannel;
  weddingId: string | null;
  plannerId: string | null;
  conversationId: string | null;
  /** Null once the 90-day retention has erased it. */
  preview: ProposalPreview | null;
  result: ProposalResult | null;
  createdAt: string;
  expiresAt: string;
  decidedAt: string | null;
}

/** Tenant and people behind an execution, read from the proposal row and the verified decider. */
export interface ExecutionScope {
  proposalId: string;
  weddingId: string | null;
  plannerId: string | null;
  deciderId: string;
}

/** Stored with a STALE proposal and translated by localizeDecision(). */
export type StaleReason =
  | 'rsvp_changed'
  | 'rsvp_seated'
  | 'seating_changed'
  | 'table_changed'
  | 'table_full'
  | 'invoice_changed'
  | 'outdated_version';

export type CheckResult = { ok: true } | { ok: false; reason: StaleReason };

export interface ProposalExecutor<P = unknown> {
  /** Bump when the payload changes shape: pending proposals of an older version become STALE. */
  version: number;
  roles: readonly AgentRole[];
  scope: 'wedding' | 'planner';
  payloadSchema: z.ZodType<P>;
  /** Locks the rows it reads and compares them with the payload. Must not write. */
  check(tx: Prisma.TransactionClient, payload: P, scope: ExecutionScope): Promise<CheckResult>;
  /** Runs after a successful check, in the same transaction. Throwing rolls everything back. */
  execute(tx: Prisma.TransactionClient, payload: P, scope: ExecutionScope): Promise<ProposalResult>;
  afterCommit?(payload: P, scope: ExecutionScope): Promise<void>;
}
