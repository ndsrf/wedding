/** Settings of a live run, from EVALS_* environment variables. */

import type { EvalCase } from './types';

export interface LiveConfig {
  runs: number;
  concurrency: number;
  timeoutMs: number;
  /** Attempts per run when the provider answers 429 or 5xx. */
  maxAttempts: number;
  retryDelayMs: number;
  /** Shares, from 0 to 1. */
  minSelection: number;
  minArguments: number;
}

const DEFAULTS: LiveConfig = {
  runs: 3,
  concurrency: 4,
  timeoutMs: 120_000,
  maxAttempts: 3,
  retryDelayMs: 5_000,
  minSelection: 0.9,
  minArguments: 0.9,
};

export function readConfig(env: Record<string, string | undefined> = process.env): LiveConfig {
  const read = (name: string, fallback: number, min: number, max: number, integer = true) => {
    const raw = env[name]?.trim();
    if (!raw) return fallback;
    const value = Number(raw);
    if (!Number.isFinite(value) || value < min || value > max || (integer && !Number.isInteger(value))) {
      throw new Error(`${name} must be ${integer ? 'a whole number' : 'a number'} from ${min} to ${max}, not "${raw}".`);
    }
    return value;
  };
  return {
    ...DEFAULTS,
    runs: read('EVALS_RUNS', DEFAULTS.runs, 1, 20),
    concurrency: read('EVALS_CONCURRENCY', DEFAULTS.concurrency, 1, 10),
    timeoutMs: read('EVALS_CASE_TIMEOUT_MS', DEFAULTS.timeoutMs, 1_000, 600_000),
    minSelection: read('EVALS_MIN_SELECTION', DEFAULTS.minSelection, 0, 1, false),
    minArguments: read('EVALS_MIN_ARGUMENTS', DEFAULTS.minArguments, 0, 1, false),
  };
}

/** Limits a run to the cases in EVALS_CASES, a comma-separated list of ids. */
export function selectCases(cases: EvalCase[], filter = process.env.EVALS_CASES): EvalCase[] {
  const ids = filter?.split(',').map((id) => id.trim()).filter(Boolean) ?? [];
  const unknown = ids.filter((id) => !cases.some((c) => c.id === id));
  if (unknown.length > 0) throw new Error(`Unknown eval case(s): ${unknown.join(', ')}`);
  return ids.length > 0 ? cases.filter((c) => ids.includes(c.id)) : cases;
}
