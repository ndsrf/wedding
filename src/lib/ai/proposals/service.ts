/**
 * NupciBot proposal service — "propose, then commit".
 *
 * Approval tools only create proposals. A human commits them through a channel
 * (web, WhatsApp code, approval page), never the model. Identity, role and
 * tenant are checked again on every decision, and the claim, precondition
 * check, write and status change share one transaction.
 *
 * Design: docs/specs/nupcibot-agentic-upgrade.md
 */

import { Prisma } from '@prisma/client';
import type { AgentActionProposal } from '@prisma/client';
import { prisma } from '@/lib/db/prisma';
import type { AgentChannel, PendingApprovalResult, ProposalPreview } from '@/lib/ai/agent/types';
import type { ToolContext } from '@/lib/ai/tool-handlers';
import { currentTraceId, traceProposal } from '@/lib/ai/agent/tracing';
import { MAX_CODE_ATTEMPTS, codeMatches, generateCode, hashCode } from './codes';
import { PROPOSAL_EXECUTORS } from './executors';
import type { DecisionResult, ExecutionScope, ProposalDecider, ProposalResult, ProposalView } from './types';

export const PROPOSAL_TTL_MS = 15 * 60 * 1000;
export const PROPOSAL_RETENTION_DAYS = 90;

const MAX_LISTED = 50;

// ── Access ────────────────────────────────────────────────────────────────────

/**
 * Proposals this decider may see and decide, as a query filter, or null for none.
 * An empty id must never reach Prisma, which treats undefined as "no filter".
 */
function accessFilter(decider: ProposalDecider): Prisma.AgentActionProposalWhereInput | null {
  // MCP callers hold an API key; their proposals are decided by a signed-in user.
  if (!decider.id || (decider.channel !== 'web' && decider.channel !== 'whatsapp')) return null;

  let tenant: Prisma.AgentActionProposalWhereInput;
  if (decider.role === 'wedding_admin' && decider.weddingId) {
    tenant = { wedding_id: decider.weddingId };
  } else if (decider.role === 'planner' && decider.plannerId) {
    tenant = {
      OR: [
        { wedding_id: null, planner_id: decider.plannerId },
        { wedding: { planner_id: decider.plannerId } },
      ],
    };
  } else {
    return null;
  }

  const allowedTools = Object.entries(PROPOSAL_EXECUTORS)
    .filter(([, executor]) => executor.roles.includes(decider.role))
    .map(([name]) => name);

  return {
    tool_name: { in: allowedTools },
    AND: [tenant, { OR: [{ channel: 'mcp' }, { actor_id: decider.id, actor_role: decider.role }] }],
  };
}

function findAccessible(
  client: Prisma.TransactionClient,
  decider: ProposalDecider,
  id: string,
): Promise<AgentActionProposal | null> {
  const access = accessFilter(decider);
  if (!access || typeof id !== 'string' || !id) return Promise.resolve(null);
  return client.agentActionProposal.findFirst({ where: { AND: [{ id }, access] } });
}

// ── Mapping ───────────────────────────────────────────────────────────────────

function isOverdue(proposal: AgentActionProposal): boolean {
  return proposal.expires_at <= new Date();
}

function toView(p: AgentActionProposal): ProposalView {
  return {
    id: p.id,
    toolName: p.tool_name,
    status: p.status === 'PENDING' && isOverdue(p) ? 'EXPIRED' : p.status,
    channel: p.channel as AgentChannel,
    weddingId: p.wedding_id,
    plannerId: p.planner_id,
    conversationId: p.conversation_id,
    preview: p.preview as unknown as ProposalPreview | null,
    result: p.result as ProposalResult | null,
    createdAt: p.created_at.toISOString(),
    expiresAt: p.expires_at.toISOString(),
    decidedAt: p.decided_at?.toISOString() ?? null,
  };
}

/** Outcome of a proposal someone already decided. */
function toPastDecision(p: AgentActionProposal): DecisionResult {
  switch (p.status) {
    case 'EXECUTED':
      return { status: 'executed', proposalId: p.id, result: p.result as ProposalResult | null, alreadyDecided: true };
    case 'REJECTED':
      return { status: 'rejected', proposalId: p.id, alreadyDecided: true };
    case 'EXPIRED':
      return { status: 'expired', proposalId: p.id };
    case 'STALE':
      return { status: 'stale', proposalId: p.id, reason: (p.result as { reason?: string } | null)?.reason ?? null };
    case 'FAILED':
      return { status: 'failed', proposalId: p.id };
    case 'PENDING':
      throw new Error('Proposal is still pending');
  }
}

function logError(event: string, proposalId: string, error: unknown): void {
  // The class only: messages can carry guest names or invoice data.
  console.error(`[PROPOSALS] ${event} failed for proposal ${proposalId}: ${error instanceof Error ? error.name : 'unknown'}`);
}

// ── Create ────────────────────────────────────────────────────────────────────

interface NewProposal {
  toolName: string;
  payload: unknown;
  preview: ProposalPreview;
  traceId?: string;
}

export function createProposal(ctx: ToolContext, p: NewProposal): Promise<PendingApprovalResult> {
  return traceProposal('create', { toolName: p.toolName }, () => insertProposal(ctx, p));
}

async function insertProposal(ctx: ToolContext, p: NewProposal): Promise<PendingApprovalResult> {
  const { actor } = ctx;
  if (!actor?.id || !actor.channel) throw new Error('A proposal needs an identified actor');

  const executor = PROPOSAL_EXECUTORS[p.toolName];
  if (!executor) throw new Error(`Not an approval tool: ${p.toolName}`);
  if (!executor.roles.includes(ctx.role)) throw new Error(`Role not allowed for ${p.toolName}`);

  const weddingId = executor.scope === 'wedding' ? ctx.weddingId : undefined;
  const plannerId = executor.scope === 'planner' ? ctx.plannerId : undefined;
  if (!weddingId && !plannerId) throw new Error('A proposal needs a tenant');

  const payload = executor.payloadSchema.parse(p.payload);
  const proposal = await prisma.agentActionProposal.create({
    data: {
      tool_name: p.toolName,
      tool_version: executor.version,
      wedding_id: weddingId ?? null,
      planner_id: plannerId ?? null,
      actor_id: actor.id,
      actor_role: ctx.role,
      channel: actor.channel,
      conversation_id: actor.conversationId ?? null,
      payload: payload as Prisma.InputJsonValue,
      preview: p.preview as unknown as Prisma.InputJsonValue,
      trace_id: p.traceId ?? currentTraceId() ?? null,
      expires_at: new Date(Date.now() + PROPOSAL_TTL_MS),
    },
  });

  return {
    status: 'pending_approval',
    proposalId: proposal.id,
    preview: p.preview,
    expiresAt: proposal.expires_at.toISOString(),
    message:
      'Nothing has been changed yet. This change is waiting for a person to approve it outside this conversation; ' +
      'you cannot approve it yourself. Summarize it for the user and say it is pending approval. Do not say it is done.',
  };
}

// ── Read ──────────────────────────────────────────────────────────────────────

/** Proposals the decider can still act on, oldest first. */
export async function listPendingProposals(
  decider: ProposalDecider,
  opts: { conversationId?: string } = {},
): Promise<ProposalView[]> {
  const access = accessFilter(decider);
  if (!access) return [];
  const rows = await prisma.agentActionProposal.findMany({
    where: {
      ...access,
      status: 'PENDING',
      expires_at: { gt: new Date() },
      ...(opts.conversationId !== undefined ? { conversation_id: opts.conversationId } : {}),
    },
    orderBy: { created_at: 'asc' },
    take: MAX_LISTED,
  });
  return rows.map(toView);
}

export async function getProposal(decider: ProposalDecider, id: string): Promise<ProposalView | null> {
  const proposal = await findAccessible(prisma, decider, id);
  return proposal && toView(proposal);
}

// ── Decide ────────────────────────────────────────────────────────────────────

export async function confirmProposal(decider: ProposalDecider, id: string): Promise<DecisionResult> {
  const proposal = await findAccessible(prisma, decider, id);
  if (!proposal) return { status: 'not_found' };
  return traceProposal('confirm', { toolName: proposal.tool_name }, () => commitProposal(decider, id));
}

async function commitProposal(decider: ProposalDecider, id: string): Promise<DecisionResult> {
  // Set once the row is locked and ours to decide: only then may an error mark it FAILED.
  let claimed = false;
  let afterCommit: (() => Promise<void>) | undefined;
  let decision: DecisionResult;

  try {
    decision = await prisma.$transaction(
      async (tx): Promise<DecisionResult> => {
        await tx.$queryRaw`SELECT 1 FROM "agent_action_proposals" WHERE "id" = ${id} FOR UPDATE`;
        const proposal = await findAccessible(tx, decider, id);
        if (!proposal) return { status: 'not_found' };
        if (proposal.status !== 'PENDING') return toPastDecision(proposal);
        if (isOverdue(proposal)) {
          await tx.agentActionProposal.update({ where: { id }, data: { status: 'EXPIRED' } });
          return { status: 'expired', proposalId: id };
        }
        claimed = true;

        const decided = { decided_at: new Date(), decided_by: decider.id };
        const markStale = async (reason: string): Promise<DecisionResult> => {
          await tx.agentActionProposal.update({
            where: { id },
            data: { status: 'STALE', result: { reason }, ...decided },
          });
          return { status: 'stale', proposalId: id, reason };
        };

        const executor = PROPOSAL_EXECUTORS[proposal.tool_name];
        const payload = executor.payloadSchema.safeParse(proposal.payload);
        if (proposal.tool_version !== executor.version || !payload.success) {
          return markStale('This proposal was made by an older version of the app.');
        }

        const scope: ExecutionScope = {
          proposalId: id,
          weddingId: proposal.wedding_id,
          plannerId: proposal.planner_id,
          deciderId: decider.id,
        };
        const check = await executor.check(tx, payload.data, scope);
        if (!check.ok) return markStale(check.reason);

        const result = await executor.execute(tx, payload.data, scope);
        await tx.agentActionProposal.update({
          where: { id },
          data: { status: 'EXECUTED', result: result as Prisma.InputJsonValue, ...decided },
        });
        afterCommit = async () => executor.afterCommit?.(payload.data, scope);
        return { status: 'executed', proposalId: id, result, alreadyDecided: false };
      },
      { timeout: 15_000 },
    );
  } catch (error) {
    if (!claimed) throw error;
    logError('execution', id, error);
    // Conditional: the rollback released the lock, so someone else may have
    // decided it meanwhile, or the commit may have landed despite the error.
    const { count } = await prisma.agentActionProposal.updateMany({
      where: { id, status: 'PENDING' },
      data: { status: 'FAILED', decided_at: new Date(), decided_by: decider.id },
    });
    if (count > 0) return { status: 'failed', proposalId: id };
    const current = await findAccessible(prisma, decider, id);
    return current ? toPastDecision(current) : { status: 'not_found' };
  }

  if (afterCommit) {
    try {
      await afterCommit();
    } catch (error) {
      logError('afterCommit', id, error);
    }
  }
  return decision;
}

export async function rejectProposal(decider: ProposalDecider, id: string): Promise<DecisionResult> {
  const proposal = await findAccessible(prisma, decider, id);
  if (!proposal) return { status: 'not_found' };
  return traceProposal('reject', { toolName: proposal.tool_name }, () => discardProposal(decider, id));
}

async function discardProposal(decider: ProposalDecider, id: string): Promise<DecisionResult> {
  // One statement per outcome: a concurrent confirm holds the row lock, and the
  // status is evaluated again once it is released.
  const now = new Date();
  const rejected = await prisma.agentActionProposal.updateMany({
    where: { id, status: 'PENDING', expires_at: { gt: now } },
    data: { status: 'REJECTED', decided_at: now, decided_by: decider.id },
  });
  if (rejected.count > 0) return { status: 'rejected', proposalId: id, alreadyDecided: false };

  await prisma.agentActionProposal.updateMany({
    where: { id, status: 'PENDING', expires_at: { lte: now } },
    data: { status: 'EXPIRED' },
  });
  const current = await findAccessible(prisma, decider, id);
  return current ? toPastDecision(current) : { status: 'not_found' };
}

// ── Codes ─────────────────────────────────────────────────────────────────────

/** Serializes code operations per actor, so codes stay unique and parallel guesses are all counted. */
async function lockActorCodes(tx: Prisma.TransactionClient, actorId: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`nupcibot-codes:${actorId}`}, 0))`;
}

/**
 * Creates (or replaces) the code of a pending proposal. The caller must send it
 * straight to the actor and never put it in anything the model reads.
 */
export async function issueCode(proposalId: string): Promise<string> {
  return prisma.$transaction(async (tx) => {
    const { actor_id } = await tx.agentActionProposal.findUniqueOrThrow({
      where: { id: proposalId },
      select: { actor_id: true },
    });
    await lockActorCodes(tx, actor_id);

    const others = await tx.agentActionProposal.findMany({
      where: { actor_id, status: 'PENDING', code_hash: { not: null }, id: { not: proposalId } },
      select: { id: true, code_hash: true },
    });
    let code: string | undefined;
    for (let i = 0; i < 100 && code === undefined; i++) {
      const candidate = generateCode();
      if (!others.some((o) => codeMatches(o.id, candidate, o.code_hash!))) code = candidate;
    }
    if (code === undefined) throw new Error('No free confirmation code');

    // code_attempts is kept, so a new code does not lift the lock.
    const { count } = await tx.agentActionProposal.updateMany({
      where: {
        id: proposalId,
        status: 'PENDING',
        expires_at: { gt: new Date() },
        code_attempts: { lt: MAX_CODE_ATTEMPTS },
      },
      data: { code_hash: hashCode(proposalId, code) },
    });
    if (count === 0) throw new Error('Proposal can no longer be decided by code');
    return code;
  });
}

export async function decideByCode(
  decider: ProposalDecider,
  code: string,
  decision: 'confirm' | 'reject',
): Promise<DecisionResult> {
  const access = accessFilter(decider);
  if (!access) return { status: 'not_found' };

  const match = await prisma.$transaction(async (tx): Promise<DecisionResult | { proposalId: string }> => {
    await lockActorCodes(tx, decider.id);
    const proposals = await tx.agentActionProposal.findMany({
      where: { AND: [access, { actor_id: decider.id, status: 'PENDING', code_hash: { not: null } }] },
    });

    // Overdue ones still match, so a late but correct code gets "expired".
    const unlocked = proposals.filter((p) => p.code_attempts < MAX_CODE_ATTEMPTS);
    const matches = unlocked.filter((p) => codeMatches(p.id, code, p.code_hash!));
    if (matches.length > 0) return { proposalId: matches[0].id };

    const live = proposals.filter((p) => !isOverdue(p));
    if (live.length === 0) return { status: 'not_found' };
    const guessable = live.filter((p) => p.code_attempts < MAX_CODE_ATTEMPTS);
    if (guessable.length === 0) return { status: 'locked' };

    await tx.agentActionProposal.updateMany({
      where: { id: { in: guessable.map((p) => p.id) } },
      data: { code_attempts: { increment: 1 } },
    });
    const attemptsLeft = MAX_CODE_ATTEMPTS - 1 - Math.min(...guessable.map((p) => p.code_attempts));
    return attemptsLeft > 0 ? { status: 'invalid_code', attemptsLeft } : { status: 'locked' };
  });

  if ('status' in match) return match;
  return decision === 'confirm'
    ? confirmProposal(decider, match.proposalId)
    : rejectProposal(decider, match.proposalId);
}

// ── Retention ─────────────────────────────────────────────────────────────────

/** Expires overdue proposals and erases the content of old ones, keeping the audit row. */
export async function cleanUpProposals(now = new Date()): Promise<{ expired: number; erased: number }> {
  const expired = await prisma.agentActionProposal.updateMany({
    where: { status: 'PENDING', expires_at: { lte: now } },
    data: { status: 'EXPIRED' },
  });

  const cutoff = new Date(now.getTime() - PROPOSAL_RETENTION_DAYS * 24 * 60 * 60 * 1000);
  const erased = await prisma.agentActionProposal.updateMany({
    // Every row is created with a payload and all four are erased together.
    where: { created_at: { lte: cutoff }, payload: { not: Prisma.DbNull } },
    data: { payload: Prisma.DbNull, preview: Prisma.DbNull, result: Prisma.DbNull, code_hash: null },
  });
  return { expired: expired.count, erased: erased.count };
}
