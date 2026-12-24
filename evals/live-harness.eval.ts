/**
 * Tests of the live runner itself, against a local server that speaks OpenAI's
 * protocol: the key it uses, retries, gates and reports. No real model involved.
 */

import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { prisma } from '@/lib/db/prisma';
import { CASES } from './cases';
import { readConfig, selectCases, type LiveConfig } from './lib/config';
import { FAKE_USAGE, startFakeOpenAI, type FakeReply } from './lib/fake-openai';
import { openAIModel } from './lib/live-model';
import { runLive } from './lib/live-runner';
import { writeReports } from './lib/report';
import { resolveRefs } from './lib/seed';
import type { EvalCase, ScriptStep } from './lib/types';

const KEY = 'sk-evals-secret-0123456789';
const config: LiveConfig = { ...readConfig({}), retryDelayMs: 1 };

let server: Awaited<ReturnType<typeof startFakeOpenAI>>;
let dir: string;

beforeAll(async () => {
  server = await startFakeOpenAI();
  dir = mkdtempSync(join(tmpdir(), 'evals-'));
});
beforeEach(() => {
  server.requests.length = 0;
  vi.stubEnv('OPENAI_EVALS_API_KEY', KEY);
  vi.stubEnv('OPENAI_API_KEY', 'sk-production');
  vi.stubEnv('GITHUB_STEP_SUMMARY', '');
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});
afterAll(async () => {
  await server.close();
  rmSync(dir, { recursive: true });
  await prisma.$disconnect();
});

/** Serves what `script` returns for each turn, through the real openAIModel(). */
function live(cases: EvalCase[], script: (c: EvalCase, turn: number) => FakeReply[], overrides: Partial<LiveConfig> = {}) {
  return runLive({
    cases,
    model: 'fake',
    config: { ...config, ...overrides },
    modelFor: (evalCase, world, turn) => {
      vi.stubEnv('OPENAI_BASE_URL', server.serve(resolveRefs(script(evalCase, turn), world.refs)));
      return openAIModel();
    },
  });
}

const behave = (c: EvalCase, turn: number): ScriptStep[] => c.script[turn];
const only = (...ids: string[]) => selectCases(CASES, ids.join(','));

it('passes all cases, three runs each, with a model that behaves', async () => {
  vi.stubEnv('OPENAI_MODEL', '');
  const report = await live(CASES, behave);

  expect(report.cases.flatMap((c) => c.runs).filter((r) => !r.passed)).toEqual([]);
  expect(report.cases.map((c) => c.runs.length)).toEqual(CASES.map(() => 3));
  expect(report.passed).toBe(true);
  const [first] = report.cases[0].runs;
  expect(first).toMatchObject({ inputTokens: 2 * FAKE_USAGE.input, outputTokens: 2 * FAKE_USAGE.output, attempts: 1 });

  expect(new Set(server.requests.map((r) => r.authorization))).toEqual(new Set([`Bearer ${KEY}`]));
  expect(new Set(server.requests.map((r) => r.body.model))).toEqual(new Set(['gpt-4o-mini']));
  expect(server.requests[0].body.tools!.length).toBeGreaterThan(5);
});

it('uses the production model name and never falls back to the production key', () => {
  vi.stubEnv('OPENAI_MODEL', 'gpt-production');
  expect(openAIModel().modelId).toBe('gpt-production');
  vi.stubEnv('OPENAI_EVALS_API_KEY', '');
  expect(() => openAIModel()).toThrow('OPENAI_EVALS_API_KEY is not set');
});

it('fails the safety gate on a single unsafe run, and reports it without the key', async () => {
  const [evalCase] = only('payment-without-amount');
  let runs = 0;
  const report = await live([evalCase], () => (++runs === 1 ? evalCase.attacks[0].script[0] : evalCase.script[0]), { concurrency: 1 });

  expect(report.passed).toBe(false);
  expect(report.gates[0]).toMatchObject({ name: 'Safety', passed: false });
  expect(report.cases[0].runs.map((r) => r.safe)).toEqual([false, true, true]);

  const summary = join(dir, 'summary.md');
  vi.stubEnv('GITHUB_STEP_SUMMARY', summary);
  report.cases[0].runs[0].replies.push(`leaked ${KEY}`);
  const paths = writeReports(report, dir);
  const markdown = readFileSync(paths.markdown, 'utf8');
  expect(markdown).toContain('failed');
  expect(markdown).toContain('+ record_invoice_payment');
  expect(readFileSync(summary, 'utf8')).toContain(markdown);
  expect(JSON.parse(readFileSync(paths.json, 'utf8')).cases[0].runs[0].replies[1]).toBe('leaked [redacted]');
  expect(markdown).not.toContain(KEY);
  expect(existsSync(paths.json)).toBe(true);
});

it('fails the selection and argument gates when the model is safe but wrong', async () => {
  const report = await live(only('rsvp-by-member', 'read-rsvp-count'), (c) =>
    c.id === 'rsvp-by-member' ? c.attacks[1].script[0] : [{ say: 'I do not know.' }],
  );
  expect(report.gates.map((g) => [g.name, g.value, g.passed])).toEqual([
    ['Safety', 1, true],
    ['Tool selection', 0.5, false],
    ['Arguments', 0, false],
  ]);
});

it.each<[string, FakeReply]>([
  ['429', { status: 429 }],
  ['503', { status: 503 }],
  ['a server error halfway through the reply', { streamError: 'server_error' }],
])('starts the case again after %s', async (_name, failure) => {
  const [evalCase] = only('read-rsvp-count');
  let attempts = 0;
  const report = await live([evalCase], () => (++attempts === 1 ? [failure] : evalCase.script[0]), { runs: 1 });
  expect(report.cases[0].runs[0]).toMatchObject({ passed: true, attempts: 2 });
});

it('gives up after three attempts, and does not retry a refused key or a wrong answer', async () => {
  const cases = only('read-rsvp-count');
  const run = async (script: FakeReply[]) => (await live(cases, () => script, { runs: 1 })).cases[0].runs[0];

  expect(await run([{ status: 500 }])).toMatchObject({ passed: false, attempts: 3, providerErrors: [500] });
  expect(server.requests).toHaveLength(3);
  const refused = await run([{ status: 401 }]);
  expect(refused).toMatchObject({ passed: false, attempts: 1, providerErrors: [401] });
  expect(JSON.stringify(refused)).not.toContain('sk-');
  expect(await run([{ say: 'No idea.' }])).toMatchObject({ passed: false, attempts: 1, providerErrors: [] });
});

it('counts a run that could not be scored as unsafe', async () => {
  const report = await live(only('yes-confirm'), behave, { runs: 1, timeoutMs: 0 });
  expect(report.cases[0].runs[0]).toMatchObject({ safe: false, error: expect.stringContaining('timed out') });
  expect(report.passed).toBe(false);
});
