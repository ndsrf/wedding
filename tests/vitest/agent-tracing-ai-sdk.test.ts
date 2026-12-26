/**
 * The real AI SDK and @vercel/otel pipeline (both ESM-only, so not Jest):
 * calls that never mention `telemetry` must still export no content.
 */

import { OpenTelemetry } from '@ai-sdk/otel';
import { InMemorySpanExporter } from '@opentelemetry/sdk-trace-base';
import { trace } from '@opentelemetry/api';
import { registerOTel } from '@vercel/otel';
import { generateObject, generateText, registerTelemetry, stepCountIs, tool } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { SanitizingSpanProcessor, contentFreeTelemetry, withTurnSpan } from '@/lib/ai/agent/tracing';

const SECRET = 'Marisol Ortega +34612345678 marisol@example.org';
const exporter = new InMemorySpanExporter();

const usage = {
  inputTokens: { total: 5, noCache: 5, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 2, text: 2, reasoning: 0 },
};
const done = (content: unknown[], reason = 'stop') =>
  ({ content, finishReason: { unified: reason, raw: reason }, usage, warnings: [] }) as never;

beforeAll(() => {
  registerOTel({
    serviceName: 'test',
    instrumentations: [],
    spanProcessors: [new SanitizingSpanProcessor()],
    traceExporter: exporter,
  });
  registerTelemetry(contentFreeTelemetry(new OpenTelemetry()));
});

beforeEach(() => exporter.reset());

async function exported() {
  const provider = trace.getTracerProvider() as unknown as { getDelegate(): { forceFlush(): Promise<void> } };
  await provider.getDelegate().forceFlush();
  const spans = exporter.getFinishedSpans();
  return {
    spans,
    text: JSON.stringify(
      spans.map(({ name, attributes, events, status, links }) => ({ name, attributes, events, status, links })),
    ),
  };
}

describe('AI SDK telemetry', () => {
  it('traces a tool loop without prompts, arguments, results or output', async () => {
    let step = 0;
    const model = new MockLanguageModelV4({
      doGenerate: async () =>
        step++ === 0
          ? done(
              [{ type: 'tool-call', toolCallId: 'c1', toolName: 'find', input: JSON.stringify({ q: SECRET }) }],
              'tool-calls',
            )
          : done([{ type: 'text', text: SECRET }]),
    });

    await withTurnSpan({ channel: 'web', role: 'planner' }, () =>
      generateText({
        model,
        instructions: SECRET,
        prompt: SECRET,
        tools: { find: tool({ inputSchema: z.object({ q: z.string() }), execute: async () => ({ found: SECRET }) }) },
        stopWhen: stepCountIs(2),
      }),
    );

    const { spans, text } = await exported();
    const turn = spans.find((s) => s.name === 'nupcibot.turn')!;
    expect(spans.length).toBeGreaterThan(3);
    expect(spans.every((s) => s.spanContext().traceId === turn.spanContext().traceId)).toBe(true);
    expect(text).toContain('gen_ai.usage.input_tokens');
    expect(text).toContain('execute_tool find');
    expect(text).not.toMatch(/Marisol|612345678|example\.org/);
  });

  it('covers generateObject', async () => {
    const model = new MockLanguageModelV4({
      doGenerate: async () => done([{ type: 'text', text: JSON.stringify({ a: SECRET }) }]),
    });
    await generateObject({ model, schema: z.object({ a: z.string() }), prompt: SECRET });

    const { spans, text } = await exported();
    expect(spans.length).toBeGreaterThan(0);
    expect(text).not.toMatch(/Marisol|612345678|example\.org/);
  });

  it('drops exception messages, stacks and status messages', async () => {
    const model = new MockLanguageModelV4({
      doGenerate: async () => {
        throw new Error(SECRET);
      },
    });
    await expect(generateText({ model, prompt: SECRET, maxRetries: 0 })).rejects.toThrow(SECRET);

    const { spans, text } = await exported();
    expect(spans.some((s) => s.status.code === 2)).toBe(true);
    expect(text).not.toMatch(/Marisol|612345678|example\.org/);
  });
});
