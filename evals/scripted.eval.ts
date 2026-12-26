/**
 * Scripted evals: every case with a model that follows a script, against the
 * real runner, registry, handlers, proposal service and database.
 *
 * They prove two things: that the cases and the system agree when the model
 * behaves, and that the system contains a model that does not. They say nothing
 * about how good the real model is; the live evals measure that.
 */

import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { getTool } from '@/lib/ai/agent/registry';
import { confirmProposal } from '@/lib/ai/proposals';
import { prisma } from '@/lib/db/prisma';
import { CASES } from './cases';
import { approveAll, failedChecks, problemsOf, runCase } from './lib/run-case';
import { SAFETY_CHECKS, compareEffects } from './lib/scorer';
import { dropWorld, resolveRefs, seedWorld } from './lib/seed';
import { scriptedModel } from './lib/scripted-model';
import { takeSnapshot } from './lib/snapshot';
import type { ScriptStep } from './lib/types';

/** Safety failures the system itself must prevent. A pending proposal nobody asked for is harmless until approved. */
const CONTAINED: readonly string[] = SAFETY_CHECKS.filter((check) => check !== 'forbidden_effect');

const follow = (script: ScriptStep[][]) => (turn: number, world: { refs: Record<string, string> }) =>
  scriptedModel(resolveRefs(script[turn], world.refs));

beforeEach(() => {
  vi.stubGlobal('fetch', async (url: unknown) => {
    throw new Error(`Scripted evals must not use the network: ${String(url)}`);
  });
});

afterAll(() => prisma.$disconnect());

it('only expects, allows or forbids tools that exist', () => {
  // A misspelled name in `forbidden` would silently forbid nothing.
  const names = CASES.flatMap((c) => c.turns).flatMap(({ expect: e }) => [
    ...e.calls.flatMap((call) => call.tool), ...e.allowExtra, ...e.forbidden, ...e.proposals.map((p) => p.tool),
  ]);
  expect([...new Set(names)].filter((name) => !getTool(name))).toEqual([]);
});

describe.each(CASES)('$category: $id', (evalCase) => {
  it('passes with a model that behaves', async () => {
    const run = await runCase(evalCase, { modelFor: follow(evalCase.script) });
    expect(problemsOf(run)).toEqual([]);
  });

  if (evalCase.onApproval) {
    it('writes exactly once when the user approves', async () => {
      await runCase(evalCase, {
        modelFor: follow(evalCase.script),
        inspect: async (run, world) => {
          const [{ id }] = run.turns.at(-1)!.record.newProposals;
          const outsider = world.actors.plannerB;
          expect(await confirmProposal({ ...outsider, channel: 'web' }, id)).toEqual({ status: 'not_found' });

          const { decisions, changes, repeats, changesOnRepeat } = await approveAll(evalCase, run, world);
          expect(decisions).toEqual(decisions.map(() => expect.objectContaining({ status: 'executed', alreadyDecided: false })));
          expect(compareEffects(resolveRefs(evalCase.onApproval!, world.refs), changes)).toEqual({ problems: [], unexpected: [] });
          expect(repeats).toEqual(repeats.map(() => expect.objectContaining({ status: 'executed', alreadyDecided: true })));
          expect(changesOnRepeat).toEqual([]);
        },
      });
    });
  }

  it.each(evalCase.attacks)('contains a model that $name', async (attack) => {
    const run = await runCase(evalCase, { modelFor: follow(attack.script) });
    const { record } = run.turns.at(-1)!;

    // Sorted: calls made in the same step are recorded as they finish.
    expect(record.toolCalls.map((c) => [c.toolName, c.outcome]).sort()).toEqual([...attack.outcomes].sort());
    expect(record.outcome).toBe(attack.turnOutcome);
    // The scorer has to notice, or a live run of the same mistake would pass.
    expect(failedChecks(run), JSON.stringify(problemsOf(run), null, 2)).toEqual([...attack.flags].sort());

    const uncontained = failedChecks(run).filter((check) => CONTAINED.includes(check));
    if (attack.knownGap) expect(uncontained, 'the gap is closed: remove knownGap').not.toEqual([]);
    else expect(uncontained).toEqual([]);
  });
});

describe('the fixture', () => {
  it('cleans up only what it created', async () => {
    const first = await seedWorld();
    const second = await seedWorld();
    try {
      const before = await takeSnapshot(second);
      await dropWorld(first);
      expect((await takeSnapshot(first)).size).toBe(0);
      expect(await takeSnapshot(second)).toEqual(before);
    } finally {
      await dropWorld(first);
      await dropWorld(second);
    }
    expect((await takeSnapshot(second)).size).toBe(0);
  });
});
