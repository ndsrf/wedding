/**
 * Tracing: span tree of a turn, redaction, hashing and the export sanitizer.
 * The central check: seeded PII appears nowhere in what would be exported.
 */

import { AsyncLocalStorage } from 'async_hooks';
import { context, trace, ROOT_CONTEXT, SpanStatusCode, type Context } from '@opentelemetry/api';
import {
  BasicTracerProvider,
  InMemorySpanExporter,
  SimpleSpanProcessor,
  type ReadableSpan,
} from '@opentelemetry/sdk-trace-base';

const mockOpenAICreate = jest.fn();

jest.mock('openai', () => ({
  __esModule: true,
  default: jest.fn().mockImplementation(() => ({ chat: { completions: { create: mockOpenAICreate } } })),
}));
jest.mock('@google/genai', () => ({ GoogleGenAI: jest.fn() }));
jest.mock('@/lib/license/usage', () => ({
  checkResourceLimit: jest.fn().mockResolvedValue({ allowed: true }),
  recordResourceUsage: jest.fn(),
  formatLimitError: jest.fn(),
}));
jest.mock('@/lib/i18n/server', () => ({ t: jest.fn().mockResolvedValue('Contact the couple.') }));

import {
  SanitizingSpanProcessor,
  agentTelemetry,
  contentFreeTelemetry,
  currentTraceId,
  hashId,
  redact,
  traceExportSettings,
  traceProposal,
  traceToolCall,
  withTurnSpan,
} from '@/lib/ai/agent/tracing';
import { generateWeddingReply } from '@/lib/ai/wedding-assistant';

const PII = {
  name: 'Marisol Ortega',
  email: 'marisol.ortega@example.org',
  phone: '+34612345678',
  message: 'we cannot come because grandma is in hospital',
  token: '3f2b9a1c-77de-4a0e-9c11-5d8e2f6a4b90',
};

const storage = new AsyncLocalStorage<Context>();
const exporter = new InMemorySpanExporter();

beforeAll(() => {
  context.setGlobalContextManager({
    active: () => storage.getStore() ?? ROOT_CONTEXT,
    with: (ctx, fn, thisArg, ...args) => storage.run(ctx, () => fn.call(thisArg, ...args)),
    bind: (_ctx, target) => target,
    enable() {
      return this;
    },
    disable() {
      return this;
    },
  });
  trace.setGlobalTracerProvider(
    new BasicTracerProvider({
      spanProcessors: [new SanitizingSpanProcessor(), new SimpleSpanProcessor(exporter)],
    }),
  );
});

beforeEach(() => {
  exporter.reset();
  process.env.AGENT_TRACE_HASH_KEY = 'test-key';
});

function serialized(spans: ReadableSpan[] = exporter.getFinishedSpans()): string {
  return JSON.stringify(
    spans.map((s) => ({
      name: s.name,
      attributes: s.attributes,
      events: s.events,
      links: s.links,
      status: s.status,
    })),
  );
}

function expectNoPII(text: string) {
  for (const value of Object.values(PII)) expect(text).not.toContain(value);
  expect(text).not.toContain('Ortega');
}

const span = (name: string) => exporter.getFinishedSpans().find((s) => s.name === name)!;

const toolDef = {
  name: 'update_rsvp',
  risk: 'approval' as const,
  redaction: {
    input: { familyId: 'hash' as const, 'members[].attending': 'safe' as const, note: 'count' as const },
    output: { status: 'safe' as const },
  },
};

describe('a turn', () => {
  it('yields the span tree with no personal data and no content', async () => {
    process.env.AI_PROVIDER = 'openai';
    process.env.OPENAI_API_KEY = 'sk-test';
    mockOpenAICreate.mockResolvedValue({
      model: 'gpt-4o-mini-2024-07-18',
      usage: { prompt_tokens: 12, completion_tokens: 3 },
      choices: [{ finish_reason: 'stop', message: { content: `Hi ${PII.name}` } }],
    });
    const logs: unknown[] = [];
    const spies = (['log', 'warn', 'error'] as const).map((level) =>
      jest.spyOn(console, level).mockImplementation((...args) => void logs.push(args)),
    );
    let traceId: string | undefined;

    const reply = await withTurnSpan(
      { channel: 'whatsapp', role: 'wedding_admin', language: 'EN', weddingId: 'w1', conversationId: PII.phone },
      async () => {
        traceId = currentTraceId();
        const answer = await generateWeddingReply(
          PII.message,
          {
            id: 'w1',
            planner_id: 'p1',
            couple_names: PII.name,
            wedding_date: new Date('2027-05-01'),
            rsvp_cutoff_date: new Date('2027-04-01'),
          } as never,
          { name: PII.name, magic_token: PII.token, members: [] } as never,
          'EN',
        );
        await traceToolCall(
          toolDef,
          { familyId: 'fam-1', members: [{ name: PII.name, attending: false }], note: PII.message, email: PII.email },
          () =>
            traceProposal('create', { toolName: 'update_rsvp' }, async () => ({
              status: 'pending_approval',
              preview: { subject: PII.name },
            })),
        );
        return answer;
      },
    );
    spies.forEach((spy) => spy.mockRestore());

    expect(reply).toBe(`Hi ${PII.name}`);

    const turn = span('nupcibot.turn');
    const tool = span('nupcibot.tool');
    const llm = span('chat gpt-4o-mini');
    expect(llm.parentSpanContext?.spanId).toBe(turn.spanContext().spanId);
    expect(tool.parentSpanContext?.spanId).toBe(turn.spanContext().spanId);
    expect(span('nupcibot.proposal').parentSpanContext?.spanId).toBe(tool.spanContext().spanId);
    expect(traceId).toBe(turn.spanContext().traceId);

    expect(llm.attributes).toMatchObject({
      'gen_ai.request.model': 'gpt-4o-mini',
      'gen_ai.response.model': 'gpt-4o-mini-2024-07-18',
      'gen_ai.usage.input_tokens': 12,
      'gen_ai.usage.output_tokens': 3,
    });
    expect(turn.attributes['nupcibot.wedding_id_hash']).toBe(hashId('w1'));
    expect(tool.attributes['nupcibot.tool.outcome']).toBe('pending_approval');
    expect(JSON.parse(tool.attributes['nupcibot.tool.input'] as string)).toEqual({
      familyId: hashId('fam-1'),
      members: [{ attending: false }],
      note: PII.message.length,
    });
    expectNoPII(serialized());
    expectNoPII(JSON.stringify(logs));
  });

  it('rethrows the same error and records only its class', async () => {
    class RsvpError extends Error {}
    const failure = new RsvpError(`no family for ${PII.email} ${PII.phone}: ${PII.message}`);

    await expect(
      withTurnSpan({ channel: 'web', role: 'planner' }, () =>
        traceToolCall(toolDef, { note: PII.message }, async () => {
          throw failure;
        }),
      ),
    ).rejects.toBe(failure);

    const tool = span('nupcibot.tool');
    expect(tool.status).toEqual({ code: SpanStatusCode.ERROR });
    expect(tool.attributes['nupcibot.error_class']).toBe('RsvpError');
    expect(tool.attributes['nupcibot.tool.outcome']).toBe('exception');
    expectNoPII(serialized());
  });

  it('still runs when the tracer itself fails', async () => {
    const spy = jest.spyOn(trace, 'getTracer').mockImplementation(() => {
      throw new Error('tracer down');
    });
    const fn = jest.fn().mockResolvedValue('done');
    await expect(withTurnSpan({ channel: 'web', role: 'planner' }, fn)).resolves.toBe('done');
    expect(fn).toHaveBeenCalledTimes(1);
    spy.mockRestore();
  });
});

describe('sanitizer', () => {
  it('rewrites spans from any instrumentation', () => {
    const tracer = trace.getTracer('other');
    const s = tracer.startSpan(`fetch GET https://api.example.com/m/${PII.token}?api_key=secret123`, {
      attributes: {
        'url.full': `https://api.example.com/media/${PII.token}?api_key=secret123`,
        'url.query': '?api_key=secret123',
        'url.path': `/rsvp/${PII.token}`,
        'http.target': `/rsvp/${PII.token}`,
        'http.route': '/api/rsvp/[token]',
        'db.query.text': `SELECT * FROM families WHERE name = '${PII.name}'`,
        'error.type': `bad input ${PII.email}`,
        'gen_ai.input.messages': PII.message,
        'gen_ai.output.messages': PII.message,
        'gen_ai.system_instructions': PII.name,
        'gen_ai.tool.call.arguments': PII.phone,
        'gen_ai.tool.call.result': PII.email,
        'custom.anything': PII.name,
      },
    });
    s.recordException(new Error(`${PII.message} ${PII.email}`));
    s.setStatus({ code: SpanStatusCode.ERROR, message: PII.message });
    s.addEvent('debug', { value: PII.message });
    s.end();
    tracer.startSpan(`GET /rsvp/${PII.token}?name=${PII.name}`).end();

    const [first, second] = exporter.getFinishedSpans();
    expect(first.name).toBe('fetch GET https://api.example.com');
    expect(second.name.startsWith('GET /rsvp/:x')).toBe(true);
    expect(first.attributes).toEqual({
      'url.full': 'https://api.example.com',
      'http.route': '/api/rsvp/[token]',
    });
    expect(first.events.map((e) => e.attributes)).toEqual([{ 'exception.type': 'Error' }]);
    const out = serialized([first]);
    expectNoPII(out);
    expect(out).not.toContain('secret123');
  });
});

describe('redact', () => {
  it('denies by default', () => {
    expect(redact({ name: PII.name, nested: { email: PII.email } })).toEqual({});
    expect(redact({ user: { name: PII.name } }, { user: 'safe' })).toEqual({});
    expect(redact(PII.message)).toBeUndefined();
  });

  it('applies hash, count and array paths', () => {
    expect(
      redact({ families: [{ id: 'a', name: PII.name }], tags: ['x', 'y'] }, { 'families[].id': 'hash', tags: 'count' }),
    ).toEqual({ families: [{ id: hashId('a') }], tags: 2 });
  });

  it('does not throw on odd input', () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    const hostile = {
      get boom(): string {
        throw new Error('no');
      },
    };
    for (const value of [null, undefined, BigInt(1), Symbol('s'), () => 1, cyclic, hostile, new Date('nope')]) {
      expect(() => redact(value, { 'self.self': 'safe', boom: 'safe', '': 'hash' })).not.toThrow();
    }
  });
});

describe('hashId', () => {
  const original = { ...process.env };
  afterEach(() => {
    process.env = { ...original };
  });

  it('is keyed, truncated and never unkeyed', () => {
    const dedicated = hashId(PII.phone);
    expect(dedicated).toMatch(/^[0-9a-f]{16}$/);
    delete process.env.AGENT_TRACE_HASH_KEY;
    process.env.NEXTAUTH_SECRET = 'auth-secret';
    expect(hashId(PII.phone)).toMatch(/^[0-9a-f]{16}$/);
    expect(hashId(PII.phone)).not.toBe(dedicated);
    delete process.env.NEXTAUTH_SECRET;
    delete process.env.AUTH_SECRET;
    expect(hashId(PII.phone)).toBe('unkeyed');
  });
});

describe('telemetry options', () => {
  it('never records content', () => {
    expect(agentTelemetry('x')).toEqual({ functionId: 'x', recordInputs: false, recordOutputs: false });
  });

  it('overrides what a call asks for', () => {
    const seen: unknown[] = [];
    const wrapped = contentFreeTelemetry({ onStart: (event: unknown) => void seen.push(event) });
    wrapped.onStart?.({ callId: '1', recordInputs: true } as never);
    expect(seen).toEqual([{ callId: '1', recordInputs: false, recordOutputs: false }]);
  });
});

describe('traceExportSettings', () => {
  it('does nothing without a key', () => {
    expect(traceExportSettings({})).toEqual({});
  });

  it('sends to HyperDX with the key', () => {
    expect(traceExportSettings({ HYPERDX_API_KEY: 'k' })).toEqual({
      exporter: { url: 'https://in-otel.hyperdx.io/v1/traces', headers: { authorization: 'k' } },
    });
  });

  it('lets an endpoint override win', () => {
    const env = { HYPERDX_API_KEY: 'k', OTEL_EXPORTER_OTLP_ENDPOINT: 'http://localhost:4318' };
    expect(traceExportSettings(env)).toEqual({ otlpHeaders: 'authorization=k' });
    expect(traceExportSettings({ ...env, OTEL_EXPORTER_OTLP_HEADERS: 'a=b' })).toEqual({});
  });
});
