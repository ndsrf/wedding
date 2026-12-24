/**
 * Tracing for the NupciBot agent: span helpers, redaction, hashing and the
 * export-time sanitizer. Message content and tool payloads never leave the
 * process raw. Design: docs/specs/nupcibot-agentic-upgrade.md
 */

import { createHmac } from 'crypto';
import { SpanKind, SpanStatusCode, isSpanContextValid, trace } from '@opentelemetry/api';
import type { Attributes, Span } from '@opentelemetry/api';
import type { ReadableSpan, SpanProcessor } from '@opentelemetry/sdk-trace-base';
import type { Telemetry, TelemetryOptions } from 'ai';
import type { AgentChannel, AgentRole, AgentToolDefinition, RedactionRule } from './types';

const TRACER_NAME = 'nupcibot';
const MAX_PAYLOAD_LENGTH = 4000;
const MAX_DEPTH = 8;
const HYPERDX_ENDPOINT = 'https://in-otel.hyperdx.io';

// ============================================================================
// HASHING AND REDACTION
// ============================================================================

function hashKey(): string | Buffer | undefined {
  if (process.env.AGENT_TRACE_HASH_KEY) return process.env.AGENT_TRACE_HASH_KEY;
  const authSecret = process.env.NEXTAUTH_SECRET || process.env.AUTH_SECRET;
  return authSecret ? createHmac('sha256', authSecret).update('nupcibot-trace-hash').digest() : undefined;
}

/** Keyed, truncated HMAC. Without a key nothing is derived from the value. */
export function hashId(value: string): string {
  const key = hashKey();
  if (!key) return 'unkeyed';
  return createHmac('sha256', key).update(String(value)).digest('hex').slice(0, 16);
}

type Rules = Record<string, RedactionRule>;

function isScalar(value: unknown): boolean {
  return value === null || ['string', 'number', 'boolean', 'bigint'].includes(typeof value) || value instanceof Date;
}

function toSafe(value: unknown): unknown {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? undefined : value.toISOString();
  if (typeof value === 'bigint') return value.toString();
  return isScalar(value) ? value : undefined;
}

function applyRule(value: unknown, rule: RedactionRule): unknown {
  if (rule === 'count') {
    return Array.isArray(value) || typeof value === 'string' ? value.length : undefined;
  }
  const one = (item: unknown): unknown => {
    const safe = toSafe(item);
    if (rule === 'safe') return safe;
    return safe === undefined || safe === null ? undefined : hashId(String(safe));
  };
  // Objects are never kept whole: their keys have to be listed individually.
  return Array.isArray(value) ? value.map(one).filter((item) => item !== undefined) : one(value);
}

function walk(value: unknown, path: string, rules: Rules, depth: number): unknown {
  if (depth > MAX_DEPTH) return undefined;

  const rule = Object.prototype.hasOwnProperty.call(rules, path) ? rules[path] : undefined;
  if (rule && (rule === 'count' || isScalar(value) || (Array.isArray(value) && value.every(isScalar)))) {
    return applyRule(value, rule);
  }

  if (value === null || typeof value !== 'object') return undefined;
  // The root is always walked, so an object payload comes back as {} rather than nothing.
  const hasNestedRule =
    path === '' || Object.keys(rules).some((key) => key.startsWith(`${path}.`) || key.startsWith(`${path}[]`));
  if (!hasNestedRule) return undefined;

  if (Array.isArray(value)) {
    return value.map((item) => walk(item, `${path}[]`, rules, depth + 1) ?? null);
  }

  const entries: Array<[string, unknown]> = [];
  for (const key of Object.keys(value)) {
    let child: unknown;
    try {
      child = (value as Record<string, unknown>)[key];
    } catch {
      continue;
    }
    const kept = walk(child, path ? `${path}.${key}` : key, rules, depth + 1);
    if (kept !== undefined) entries.push([key, kept]);
  }
  return entries.length || path === '' ? Object.fromEntries(entries) : undefined;
}

/** Default-deny copy of a payload: only what `rules` lists survives. Never throws. */
export function redact(payload: unknown, rules: Rules = {}): unknown {
  try {
    return walk(payload, '', rules, 0);
  } catch {
    return undefined;
  }
}

// ============================================================================
// SPAN HELPERS
// ============================================================================

const IDENTIFIER = /^[A-Za-z_$][\w$.:-]{0,79}$/;

/** The only thing about an error that is ever recorded or logged. */
export function errorClass(error: unknown): string {
  try {
    if (!(error instanceof Error)) return typeof error;
    const name = error.constructor?.name || error.name;
    return IDENTIFIER.test(name) ? name : 'Error';
  } catch {
    return 'Error';
  }
}

function quietly(fn: () => void): void {
  try {
    fn();
  } catch {
    // A tracing failure must never break a turn.
  }
}

function setAttributes(span: Span, attributes: () => Record<string, string | number | boolean | undefined>): void {
  quietly(() => {
    for (const [key, value] of Object.entries(attributes())) {
      if (value !== undefined) span.setAttribute(key, value);
    }
  });
}

async function inSpan<T>(name: string, kind: SpanKind, fn: (span: Span) => Promise<T>): Promise<T> {
  let started = false;
  const run = async (span: Span): Promise<T> => {
    started = true;
    try {
      return await fn(span);
    } catch (error) {
      quietly(() => {
        span.setAttribute('nupcibot.error_class', errorClass(error));
        span.setStatus({ code: SpanStatusCode.ERROR });
      });
      throw error;
    } finally {
      quietly(() => span.end());
    }
  };

  try {
    return await trace.getTracer(TRACER_NAME).startActiveSpan(name, { kind }, run);
  } catch (error) {
    if (started) throw error;
    return fn(trace.wrapSpanContext({ traceId: '', spanId: '', traceFlags: 0 }));
  }
}

const label = (value: unknown): string | undefined =>
  typeof value === 'string' && IDENTIFIER.test(value) ? value : undefined;

const hashed = (value: unknown): string | undefined =>
  typeof value === 'string' && value ? hashId(value) : undefined;

export function withTurnSpan<T>(
  attrs: {
    channel: AgentChannel;
    role: AgentRole;
    language?: string | null;
    weddingId?: string | null;
    plannerId?: string | null;
    conversationId?: string | null;
    promptVersion?: string | null;
  },
  fn: (span: Span) => Promise<T>,
): Promise<T> {
  return inSpan('nupcibot.turn', SpanKind.INTERNAL, (span) => {
    setAttributes(span, () => ({
      'nupcibot.channel': attrs.channel,
      'nupcibot.role': attrs.role,
      'nupcibot.language': label(attrs.language),
      'nupcibot.wedding_id_hash': hashed(attrs.weddingId),
      'nupcibot.planner_id_hash': hashed(attrs.plannerId),
      'nupcibot.conversation_id_hash': hashed(attrs.conversationId),
      'nupcibot.prompt_version': label(attrs.promptVersion),
    }));
    return fn(span);
  });
}

function serialize(payload: unknown, rules: Rules | undefined): string | undefined {
  const redacted = redact(payload, rules);
  return redacted === undefined ? undefined : JSON.stringify(redacted)?.slice(0, MAX_PAYLOAD_LENGTH);
}

export function traceToolCall<T>(
  def: Pick<AgentToolDefinition, 'name' | 'risk' | 'redaction'>,
  input: unknown,
  fn: () => Promise<T>,
): Promise<T> {
  return inSpan('nupcibot.tool', SpanKind.INTERNAL, async (span) => {
    setAttributes(span, () => ({
      'nupcibot.tool.name': def.name,
      'nupcibot.tool.risk': def.risk,
      'nupcibot.tool.input': serialize(input, def.redaction.input),
    }));
    try {
      const result = await fn();
      setAttributes(span, () => ({
        'nupcibot.tool.outcome':
          (result as { status?: unknown } | null)?.status === 'pending_approval' ? 'pending_approval' : 'ok',
        'nupcibot.tool.output': serialize(result, def.redaction.output),
      }));
      return result;
    } catch (error) {
      setAttributes(span, () => ({ 'nupcibot.tool.outcome': 'exception' }));
      throw error;
    }
  });
}

export function traceProposal<T>(
  event: 'create' | 'confirm' | 'reject',
  attrs: { toolName: string; status?: string },
  fn: () => Promise<T>,
): Promise<T> {
  return inSpan('nupcibot.proposal', SpanKind.INTERNAL, async (span) => {
    setAttributes(span, () => ({
      'nupcibot.proposal.event': event,
      'nupcibot.proposal.tool_name': attrs.toolName,
      'nupcibot.proposal.status': label(attrs.status),
    }));
    const result = await fn();
    setAttributes(span, () => ({
      'nupcibot.proposal.result_status': label((result as { status?: unknown } | null)?.status),
    }));
    return result;
  });
}

interface LlmResponseShape {
  // OpenAI chat completions
  model?: unknown;
  usage?: { prompt_tokens?: unknown; completion_tokens?: unknown };
  choices?: Array<{ finish_reason?: unknown }>;
  // Gemini generateContent
  modelVersion?: unknown;
  usageMetadata?: { promptTokenCount?: unknown; candidatesTokenCount?: unknown };
  candidates?: Array<{ finishReason?: unknown }>;
}

const count = (value: unknown): number | undefined => (typeof value === 'number' ? value : undefined);

/**
 * Span for a call made with a provider SDK directly, which the AI SDK
 * telemetry never sees. Records GenAI semconv metadata only.
 */
export function traceLlmCall<T>(
  call: { provider: 'openai' | 'gcp.gemini'; model: string; functionId: string },
  fn: () => Promise<T>,
): Promise<T> {
  return inSpan(`chat ${call.model}`, SpanKind.CLIENT, async (span) => {
    setAttributes(span, () => ({
      'gen_ai.operation.name': 'chat',
      'gen_ai.provider.name': call.provider,
      'gen_ai.request.model': call.model,
      'gen_ai.agent.name': call.functionId,
    }));
    const result = await fn();
    setAttributes(span, () => {
      const res = (result ?? {}) as LlmResponseShape;
      return {
        'gen_ai.response.model': label(res.model ?? res.modelVersion),
        'gen_ai.response.finish_reasons': label(res.choices?.[0]?.finish_reason ?? res.candidates?.[0]?.finishReason),
        'gen_ai.usage.input_tokens': count(res.usage?.prompt_tokens ?? res.usageMetadata?.promptTokenCount),
        'gen_ai.usage.output_tokens': count(res.usage?.completion_tokens ?? res.usageMetadata?.candidatesTokenCount),
      };
    });
    return result;
  });
}

export function agentTelemetry(functionId: string): TelemetryOptions {
  return { functionId, recordInputs: false, recordOutputs: false };
}

export function currentTraceId(): string | undefined {
  const spanContext = trace.getActiveSpan()?.spanContext();
  return spanContext && isSpanContextValid(spanContext) ? spanContext.traceId : undefined;
}

// ============================================================================
// AI SDK INTEGRATION
// ============================================================================

const PASSTHROUGH = new Set(['executeTool', 'executeLanguageModelCall']);

/**
 * Forces recordInputs/recordOutputs off for every AI SDK call, including the
 * ones that never mention `telemetry` (both default to true).
 */
export function contentFreeTelemetry(integration: Telemetry): Telemetry {
  const source = integration as unknown as Record<string, unknown>;
  const names = new Set([
    ...Object.getOwnPropertyNames(Object.getPrototypeOf(integration)),
    ...Object.keys(source),
  ]);
  const wrapped: Record<string, unknown> = {};
  for (const name of names) {
    const method = source[name];
    if (name === 'constructor' || typeof method !== 'function') continue;
    wrapped[name] = PASSTHROUGH.has(name)
      ? method.bind(integration)
      : (event: unknown) =>
          method.call(
            integration,
            event && typeof event === 'object'
              ? Object.assign(Object.create(Object.getPrototypeOf(event)), event, {
                  recordInputs: false,
                  recordOutputs: false,
                })
              : event,
          );
  }
  return wrapped as Telemetry;
}

// ============================================================================
// EXPORT-TIME SANITIZER
// ============================================================================

const ALLOWED_PREFIXES = ['nupcibot.', 'gen_ai.usage.', 'gen_ai.request.', 'gen_ai.response.', 'gen_ai.client.'];

const ALLOWED_KEYS = new Set([
  'gen_ai.operation.name',
  'gen_ai.provider.name',
  'gen_ai.agent.name',
  'gen_ai.output.type',
  'gen_ai.tool.name',
  'gen_ai.tool.type',
  'gen_ai.tool.call.id',
  'gen_ai.embeddings.dimension.count',
  'http.method',
  'http.request.method',
  'http.status_code',
  'http.response.status_code',
  'http.response_time',
  'http.route',
  'http.scheme',
  'http.host',
  'url.scheme',
  'server.address',
  'server.port',
  'net.peer.name',
  'net.peer.port',
  'network.peer.port',
  'db.system',
  'db.system.name',
  'db.operation.name',
  'operation.name',
  'resource.name',
  'next.route',
  'next.rsc',
  'next.span_name',
  'next.span_type',
]);

/** Keys too generic to trust with free text. */
const IDENTIFIER_KEYS = new Set(['error.type', 'method', 'model', 'name']);

/** Full URLs carry tokens and API keys in paths and queries: keep the origin. */
const URL_KEYS = new Set(['http.url', 'url.full']);

const EMAIL = /[\w.+-]+(?:@|%40)[\w-]+(?:\.[\w-]+)+/gi;
const PHONE = /\+\d[\d\s().-]{5,}\d|\d{7,}/g;
const URL_IN_TEXT = /https?:\/\/[^\s"')]+/g;
const PATH_IN_TEXT = /(^|\s)(\/[^\s]*)/g;
const STATIC_SEGMENT = /^(\[[^\]]*\]|[a-z][a-z_-]{0,30}|v\d)?$/;

function originOf(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return '[url]';
  }
}

/** Strips queries and masks path segments that could be tokens, ids or names. */
function scrubText(text: string): string {
  return text
    .replace(URL_IN_TEXT, originOf)
    .replace(PATH_IN_TEXT, (_match, lead: string, path: string) => {
      const masked = path
        .split(/[?#]/)[0]
        .split('/')
        .map((segment) => (STATIC_SEGMENT.test(segment) ? segment : ':x'))
        .join('/');
      return `${lead}${masked}`;
    })
    .replace(EMAIL, '[email]')
    .replace(PHONE, '[number]');
}

function sanitizeValue(key: string, value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => sanitizeValue(key, item));
  if (typeof value !== 'string') return value;
  if (URL_KEYS.has(key)) return originOf(value);
  // Hashes are hex and would trip the phone pattern.
  if (key.startsWith('nupcibot.')) return value.replace(EMAIL, '[email]');
  return scrubText(value);
}

function sanitizeAttributes(attributes: Attributes): Attributes {
  const clean: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(attributes)) {
    if (IDENTIFIER_KEYS.has(key)) {
      if (typeof value === 'string' && IDENTIFIER.test(value)) clean[key] = value;
    } else if (URL_KEYS.has(key) || ALLOWED_KEYS.has(key) || ALLOWED_PREFIXES.some((p) => key.startsWith(p))) {
      if (key !== 'gen_ai.request.stop_sequences') clean[key] = sanitizeValue(key, value);
    }
  }
  return clean as Attributes;
}

type MutableSpan = {
  -readonly [K in 'name' | 'attributes' | 'events' | 'links' | 'status']: ReadableSpan[K];
};

function sanitizeSpan(span: MutableSpan): void {
  span.name = scrubText(span.name);
  span.attributes = sanitizeAttributes(span.attributes);
  // Exception messages and stacks routinely quote the input that caused them.
  span.events = span.events
    .filter((event) => event.name === 'exception')
    .map(({ name, time }) => {
      const type = span.events.find((e) => e.time === time)?.attributes?.['exception.type'];
      return { name, time, attributes: { 'exception.type': label(type) ?? 'Error' } };
    });
  span.links = span.links.map(({ context }) => ({ context }));
  span.status = { code: span.status.code };
}

/**
 * Default-deny rewrite of every finished span, whatever created it. It mutates
 * the span in place, so it must be registered before any exporting processor.
 */
export class SanitizingSpanProcessor implements SpanProcessor {
  onStart(): void {}

  onEnd(span: ReadableSpan): void {
    const mutable = span as unknown as MutableSpan;
    try {
      sanitizeSpan(mutable);
    } catch {
      quietly(() => {
        mutable.name = 'redacted';
        mutable.attributes = {};
        mutable.events = [];
        mutable.links = [];
        mutable.status = { code: mutable.status.code };
      });
    }
  }

  forceFlush(): Promise<void> {
    return Promise.resolve();
  }

  shutdown(): Promise<void> {
    return Promise.resolve();
  }
}

// ============================================================================
// EXPORT DESTINATION
// ============================================================================

/**
 * Where traces go. With only HYPERDX_API_KEY they go to HyperDX through an
 * explicit exporter. An OTEL_EXPORTER_OTLP_* endpoint wins: @vercel/otel then
 * builds the exporter itself and only needs the auth header in the env.
 */
export function traceExportSettings(env: Record<string, string | undefined>): {
  exporter?: { url: string; headers: Record<string, string> };
  otlpHeaders?: string;
} {
  const apiKey = env.HYPERDX_API_KEY;
  if (!apiKey) return {};
  if (env.OTEL_EXPORTER_OTLP_ENDPOINT || env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT) {
    return env.OTEL_EXPORTER_OTLP_HEADERS ? {} : { otlpHeaders: `authorization=${encodeURIComponent(apiKey)}` };
  }
  return { exporter: { url: `${HYPERDX_ENDPOINT}/v1/traces`, headers: { authorization: apiKey } } };
}
