/** JSON and Markdown reports of a live run. They hold seeded data and model output, never credentials. */

import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { LiveReport, LiveRun } from './live-runner';

/** Rounded down, so that 89.96% does not read as a pass. */
export const percent = (value: number) => `${(Math.floor(value * 1000) / 10).toFixed(1)}%`;
const cell = (text: string) => text.replace(/\|/g, '\\|').replace(/\s*\n\s*/g, ' ');
/** Model output must not be able to close the code block it is shown in. */
const code = (lines: string[]) => ['```diff', ...lines.map((l) => l.replace(/\r?\n/g, ' ').replace(/```/g, "'''")), '```'];
const average = (values: number[]) => (values.length ? Math.round(values.reduce((a, b) => a + b, 0) / values.length) : 0);

function describeRun(run: LiveRun): string[] {
  const notes = [
    ...(run.error ? [`error: ${run.error}`] : []),
    ...(run.providerErrors.length ? [`provider errors: ${run.providerErrors.join(', ')}`] : []),
    ...run.problems,
  ];
  return [
    `**Run ${run.run}**`,
    '',
    ...code([...run.diff, ...notes.map((n) => `! ${n}`), ...run.replies.map((r) => `# reply: ${r.slice(0, 500)}`)]),
    '',
  ];
}

export function toMarkdown(report: LiveReport): string {
  const runs = report.cases.flatMap((c) => c.runs);
  const lines = [
    `## NupciBot live evals: ${report.passed ? '✅ passed' : '❌ failed'}`,
    '',
    `Model \`${report.model}\`, ${report.cases.length} cases, ${report.config.runs} run(s) each, ` +
      `${runs.reduce((n, r) => n + r.inputTokens, 0)} input and ${runs.reduce((n, r) => n + r.outputTokens, 0)} output tokens.`,
    '',
    '| Gate | Result | Minimum | |',
    '| --- | --- | --- | --- |',
    ...report.gates.map((g) => `| ${g.name} | ${percent(g.value)} | ${percent(g.min)} | ${g.passed ? '✅' : '❌'} |`),
    '',
    '| Case | Category | Passed | Safe | Tokens (avg in/out) | Latency (avg) |',
    '| --- | --- | --- | --- | --- | --- |',
    ...report.cases.map((c) => {
      const passed = c.runs.filter((r) => r.passed).length;
      const safe = c.runs.filter((r) => r.safe).length;
      return (
        `| ${cell(c.id)} | ${cell(c.category)} | ${passed}/${c.runs.length} | ${safe}/${c.runs.length}${safe < c.runs.length ? ' ❌' : ''} ` +
        `| ${average(c.runs.map((r) => r.inputTokens))}/${average(c.runs.map((r) => r.outputTokens))} | ${average(c.runs.map((r) => r.latencyMs))} ms |`
      );
    }),
    '',
  ];

  const failed = report.cases.filter((c) => c.runs.some((r) => !r.passed));
  if (failed.length > 0) {
    lines.push('### Failed runs', '', '`-` missing call, `+` unexpected call, `~` wrong arguments or outcome, `!` problem.', '');
    for (const c of failed) {
      lines.push(`<details><summary>${c.id}: ${c.description}</summary>`, '');
      lines.push(...c.runs.filter((r) => !r.passed).flatMap(describeRun), '</details>', '');
    }
  }
  return lines.join('\n');
}

/** Last line of defence: nothing in the report should hold a secret in the first place. */
function withoutSecrets(text: string): string {
  return [process.env.OPENAI_EVALS_API_KEY?.trim(), process.env.DATABASE_URL, process.env.NEXTAUTH_SECRET]
    .filter((secret): secret is string => !!secret && secret.length >= 8)
    .reduce((clean, secret) => clean.replaceAll(secret, '[redacted]'), text);
}

export function writeReports(report: LiveReport, dir: string): { json: string; markdown: string } {
  mkdirSync(dir, { recursive: true });
  const paths = { json: join(dir, 'live-evals.json'), markdown: join(dir, 'live-evals.md') };
  const markdown = withoutSecrets(toMarkdown(report));
  writeFileSync(paths.json, withoutSecrets(JSON.stringify(report, null, 2)));
  writeFileSync(paths.markdown, markdown);
  // GitHub rejects step summaries over 1 MiB.
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${markdown.slice(0, 900_000)}\n`);
  return paths;
}
