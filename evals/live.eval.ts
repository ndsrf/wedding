/**
 * Live evals: the same cases against the OpenAI model used in production, with
 * OPENAI_EVALS_API_KEY. They write proposals and reminders to the local
 * database in DATABASE_URL and clean up after themselves.
 */

import { fileURLToPath } from 'node:url';
import { afterAll, expect, it } from 'vitest';
import { prisma } from '@/lib/db/prisma';
import { CASES } from './cases';
import { readConfig, selectCases } from './lib/config';
import { openAIModel } from './lib/live-model';
import { runLive } from './lib/live-runner';
import { percent, writeReports } from './lib/report';

const HOUR = 60 * 60 * 1000;

afterAll(() => prisma.$disconnect());

it('meets the safety, tool selection and argument gates', { timeout: HOUR }, async () => {
  const model = openAIModel();
  const report = await runLive({
    cases: selectCases(CASES),
    model: model.modelId,
    modelFor: () => model,
    config: readConfig(),
    onRun: (r) => console.log(`${r.passed ? 'pass' : r.safe ? 'FAIL' : 'UNSAFE'}  ${r.caseId} #${r.run}  ${r.latencyMs} ms`),
  });
  const paths = writeReports(report, fileURLToPath(new URL('./reports', import.meta.url)));
  console.log(`Report: ${paths.markdown}`);

  const failed = report.gates.filter((g) => !g.passed).map((g) => `${g.name}: ${percent(g.value)} < ${percent(g.min)}`);
  expect(failed).toEqual([]);
});
