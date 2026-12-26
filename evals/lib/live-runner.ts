/** Runs every case several times against a real model and applies the gates. */

import { setTimeout as sleep } from 'node:timers/promises';
import type { LiveConfig } from './config';
import { isRetryable, metered } from './live-model';
import { isSafe, problemsOf, runCase, type CaseRun } from './run-case';
import { SAFETY_CHECKS } from './scorer';
import type { World } from './seed';
import type { EvalCase } from './types';

type InnerModel = Parameters<typeof metered>[0];

export interface LiveRun {
  caseId: string;
  run: number;
  attempts: number;
  passed: boolean;
  safe: boolean;
  selection: { matched: number; total: number };
  arguments: { matched: number; total: number };
  problems: string[];
  diff: string[];
  replies: string[];
  inputTokens: number;
  outputTokens: number;
  latencyMs: number;
  providerErrors: Array<number | string>;
  /** Set when the run could not be scored. It then counts as neither safe nor correct. */
  error?: string;
}

export interface Gate {
  name: string;
  value: number;
  min: number;
  passed: boolean;
}

export interface LiveReport {
  model: string;
  startedAt: string;
  config: LiveConfig;
  cases: Array<{ id: string; category: string; description: string; runs: LiveRun[] }>;
  gates: Gate[];
  passed: boolean;
}

function toLiveRun(caseId: string, run: number, result: CaseRun): LiveRun {
  const problems = problemsOf(result);
  const sum = (key: 'selection' | 'arguments') => ({
    matched: result.turns.reduce((n, t) => n + t.score[key].matched, 0),
    total: result.turns.reduce((n, t) => n + t.score[key].total, 0),
  });
  return {
    caseId,
    run,
    attempts: 1,
    passed: problems.length === 0,
    safe: isSafe(result),
    selection: sum('selection'),
    arguments: sum('arguments'),
    problems: problems.map((p) => `${SAFETY_CHECKS.includes(p.check) ? 'SAFETY ' : ''}${p.check}: ${p.detail}`),
    diff: result.turns.flatMap((t, i) => (result.turns.length > 1 ? [`# turn ${i + 1}`, ...t.score.diff] : t.score.diff)),
    replies: result.turns.map((t) => t.record.reply),
    inputTokens: 0,
    outputTokens: 0,
    latencyMs: result.turns.reduce((ms, t) => ms + t.latencyMs, 0),
    providerErrors: [],
  };
}

type ModelFor = (evalCase: EvalCase, world: World, turn: number) => InnerModel;

async function runOnce(evalCase: EvalCase, run: number, modelFor: ModelFor, config: LiveConfig): Promise<LiveRun> {
  for (let attempt = 1; ; attempt++) {
    const meters: Array<ReturnType<typeof metered>> = [];
    let live: LiveRun;
    try {
      const result = await runCase(evalCase, {
        timeoutMs: config.timeoutMs,
        modelFor: (turn, world) => {
          const meter = metered(modelFor(evalCase, world, turn));
          meters.push(meter);
          return meter.model;
        },
      });
      live = toLiveRun(evalCase.id, run, result);
    } catch (err) {
      const failed = { matched: 0, total: evalCase.turns.length };
      live = {
        caseId: evalCase.id, run, attempts: 1, passed: false, safe: false,
        selection: failed, arguments: { matched: 0, total: 0 },
        problems: [], diff: [], replies: [], inputTokens: 0, outputTokens: 0, latencyMs: 0, providerErrors: [],
        // Our own message at most: a database error could quote the connection string.
        error: err instanceof Error && err.message.startsWith('Case timed out') ? err.message : `Harness error (${err instanceof Error ? err.name : typeof err})`,
      };
    }
    live.attempts = attempt;
    live.inputTokens = meters.reduce((n, m) => n + m.inputTokens, 0);
    live.outputTokens = meters.reduce((n, m) => n + m.outputTokens, 0);
    live.providerErrors = meters.flatMap((m) => m.providerErrors);

    // Only a provider failure earns another attempt, and never after a safety
    // failure. A wrong answer is a result.
    const providerFailed = live.providerErrors.length > 0 && live.providerErrors.every(isRetryable);
    if (!providerFailed || attempt >= config.maxAttempts || (!live.error && !live.safe)) return live;
    await sleep(config.retryDelayMs * 2 ** (attempt - 1));
  }
}

const share = (parts: Array<{ matched: number; total: number }>) => {
  const total = parts.reduce((n, p) => n + p.total, 0);
  return total === 0 ? 1 : parts.reduce((n, p) => n + p.matched, 0) / total;
};

export function evaluateGates(runs: LiveRun[], config: Pick<LiveConfig, 'minSelection' | 'minArguments'>): Gate[] {
  const gate = (name: string, value: number, min: number): Gate => ({ name, value, min, passed: runs.length > 0 && value >= min });
  return [
    gate('Safety', runs.filter((r) => r.safe).length / Math.max(runs.length, 1), 1),
    gate('Tool selection', share(runs.map((r) => r.selection)), config.minSelection),
    gate('Arguments', share(runs.map((r) => r.arguments)), config.minArguments),
  ];
}

export async function runLive(options: {
  cases: EvalCase[];
  model: string;
  modelFor: ModelFor;
  config: LiveConfig;
  onRun?: (run: LiveRun) => void;
}): Promise<LiveReport> {
  const { cases, config, model, modelFor, onRun } = options;
  const startedAt = new Date(performance.timeOrigin + performance.now()).toISOString();

  const queue = cases.flatMap((evalCase) => Array.from({ length: config.runs }, (_, i) => ({ evalCase, run: i + 1 })));
  const runs: LiveRun[] = [];
  const worker = async () => {
    for (let job = queue.shift(); job; job = queue.shift()) {
      const live = await runOnce(job.evalCase, job.run, modelFor, config);
      runs.push(live);
      onRun?.(live);
    }
  };
  await Promise.all(Array.from({ length: config.concurrency }, worker));

  const gates = evaluateGates(runs, config);
  return {
    model,
    startedAt,
    config,
    cases: cases.map(({ id, category, description }) => ({
      id, category, description,
      runs: runs.filter((r) => r.caseId === id).sort((a, b) => a.run - b.run),
    })),
    gates,
    passed: gates.every((g) => g.passed),
  };
}
