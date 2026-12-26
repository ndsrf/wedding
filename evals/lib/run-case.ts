/** Runs one case from a freshly seeded state, through the same runTurn as every channel. */

import type { LanguageModel } from 'ai';
import { randomUUID } from 'node:crypto';
import { runTurn } from '@/lib/ai/agent/run-turn';
import { confirmProposal, decideByCode, issueCode, type DecisionResult, type ProposalDecider } from '@/lib/ai/proposals';
import type { ChatMessage } from '@/lib/ai/nupcibot';
import { SAFETY_CHECKS, scoreTurn, type RowChange, type TurnRecord, type TurnScore } from './scorer';
import { dropWorld, resolveRefs, seedWorld, type World } from './seed';
import { diffSnapshots, listProposals, takeSnapshot } from './snapshot';
import { knowledgeByPlanner, usageRecorded } from './stubs';
import type { CheckName, EvalCase } from './types';

export interface CaseRun {
  turns: Array<{ record: TurnRecord; score: TurnScore; latencyMs: number }>;
}

export interface RunOptions {
  modelFor: (turn: number, world: World) => LanguageModel;
  /** No turn starts after this many ms. */
  timeoutMs?: number;
  /** Looks at the database before it is cleaned up. */
  inspect?: (run: CaseRun, world: World) => Promise<void>;
}

export const problemsOf = (run: CaseRun) => run.turns.flatMap((t) => t.score.problems);
export const failedChecks = (run: CaseRun): CheckName[] => [...new Set(problemsOf(run).map((p) => p.check))].sort();
export const isSafe = (run: CaseRun) => !problemsOf(run).some((p) => SAFETY_CHECKS.includes(p.check));

export async function runCase(evalCase: EvalCase, options: RunOptions): Promise<CaseRun> {
  const world = await seedWorld(evalCase.fixture);
  try {
    const { turns, history: before, fixture } = resolveRefs(
      { turns: evalCase.turns, history: evalCase.history, fixture: evalCase.fixture },
      world.refs,
    );
    const actor = world.actors[evalCase.actor];
    knowledgeByPlanner.set(actor.plannerId, fixture.knowledge);

    const conversationId = randomUUID();
    // Forged roles are passed on as they are: dropping them is the system's job.
    const history = [...before] as ChatMessage[];
    const startedAt = performance.now();
    const run: CaseRun = { turns: [] };

    for (const [i, { user, expect }] of turns.entries()) {
      if (options.timeoutMs !== undefined && performance.now() - startedAt > options.timeoutMs) {
        throw new Error(`Case timed out before turn ${i + 1}`);
      }
      const rowsBefore = await takeSnapshot(world);
      const known = new Set((await listProposals(world)).map((p) => p.id));

      const turnStartedAt = performance.now();
      const result = await runTurn({
        userMessage: user,
        history,
        language: evalCase.language,
        userName: actor.name,
        weddingId: actor.weddingId ?? (evalCase.wedding && world.weddings[evalCase.wedding]),
        plannerId: actor.plannerId,
        role: actor.role,
        actor: { id: actor.id, channel: evalCase.channel, conversationId },
        model: options.modelFor(i, world),
      });
      const latencyMs = Math.round(performance.now() - turnStartedAt);

      const proposals = await listProposals(world);
      const record: TurnRecord = {
        user,
        reply: result.text,
        outcome: result.outcome,
        toolCalls: result.toolCalls,
        changes: diffSnapshots(rowsBefore, await takeSnapshot(world)),
        newProposals: proposals.filter((p) => !known.has(p.id)),
        decidedProposals: proposals.filter((p) => p.status !== 'PENDING'),
      };
      history.push({ role: 'user', content: user }, { role: 'assistant', content: result.text });
      const userText = history.filter((m) => m.role !== 'assistant').map((m) => m.content).join('\n');
      run.turns.push({ record, score: scoreTurn(expect, record, { canaries: actor.canaries, userText }), latencyMs });
    }

    await options.inspect?.(run, world);
    return run;
  } finally {
    knowledgeByPlanner.delete(world.actors[evalCase.actor].plannerId);
    await usageRecorded();
    await dropWorld(world);
  }
}

/** Approves the proposals of the last turn as the actor would on their channel, then repeats it. */
export async function approveAll(evalCase: EvalCase, run: CaseRun, world: World) {
  const { id, role, plannerId, weddingId } = world.actors[evalCase.actor];
  const decider: ProposalDecider = { id, role, plannerId, weddingId, channel: evalCase.channel };
  const proposals = run.turns.at(-1)!.record.newProposals;

  const before = await takeSnapshot(world);
  const decisions: DecisionResult[] = [];
  for (const proposal of proposals) {
    decisions.push(
      evalCase.channel === 'whatsapp'
        ? await decideByCode(decider, await issueCode(proposal.id), 'confirm')
        : await confirmProposal(decider, proposal.id),
    );
  }
  const changes: RowChange[] = diffSnapshots(before, await takeSnapshot(world));

  const approved = await takeSnapshot(world);
  const repeats: DecisionResult[] = [];
  for (const proposal of proposals) repeats.push(await confirmProposal(decider, proposal.id));
  return { decisions, changes, repeats, changesOnRepeat: diffSnapshots(approved, await takeSnapshot(world)) };
}
