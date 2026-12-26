/** The production model with the evals' own key, and a meter around it. */

import { createOpenAI } from '@ai-sdk/openai';
import { APICallError, wrapLanguageModel, type LanguageModel } from 'ai';
import { getChatModel } from '@/lib/ai/provider';

type ModelV4 = Exclude<Parameters<typeof wrapLanguageModel>[0]['model'], string>;

/** The model name the app uses with OpenAI: OPENAI_MODEL, or the default in provider.ts. */
export function productionModelName(): string {
  process.env.AI_PROVIDER = 'openai';
  const model = getChatModel();
  return typeof model === 'string' ? model : model.modelId;
}

export function openAIModel(): ModelV4 {
  const apiKey = process.env.OPENAI_EVALS_API_KEY?.trim();
  if (!apiKey) {
    throw new Error(
      'OPENAI_EVALS_API_KEY is not set. The live evals only use that key, never OPENAI_API_KEY. ' +
        'See "NupciBot Evals" in README.md.',
    );
  }
  return createOpenAI({ apiKey })(productionModelName());
}

export interface Meter {
  model: LanguageModel;
  inputTokens: number;
  outputTokens: number;
  /** HTTP status, or the error code of a stream that failed after a 200. Never the message, which may quote the key. */
  providerErrors: Array<number | string>;
}

const TRANSIENT_CODES = new Set(['server_error', 'rate_limit_exceeded', 'slow_down', 'server_is_overloaded']);

export const isRetryable = (error: number | string) =>
  typeof error === 'number' ? error === 429 || error >= 500 : TRANSIENT_CODES.has(error);

function streamErrorCode(error: unknown): string {
  // OpenAI nests it: { type: 'error', error: { code } } or { response: { error: { code } } }.
  const e = (error ?? {}) as { code?: unknown; error?: { code?: unknown }; response?: { error?: { code?: unknown } } };
  const code = [e.code, e.error?.code, e.response?.error?.code].find((c) => typeof c === 'string');
  return typeof code === 'string' && /^\w{1,60}$/.test(code) ? code : 'stream_error';
}

/**
 * Counts tokens and records provider errors. It also turns off the SDK's own
 * retries: a retry inside a turn would eat its time budget, so the runner
 * starts the case again instead.
 */
export function metered(inner: ModelV4): Meter {
  const meter: Meter = { model: inner, inputTokens: 0, outputTokens: 0, providerErrors: [] };
  meter.model = wrapLanguageModel({
    model: inner,
    middleware: {
      specificationVersion: 'v4',
      wrapStream: async ({ doStream }) => {
        let result: Awaited<ReturnType<typeof doStream>>;
        try {
          result = await doStream();
        } catch (error) {
          if (!APICallError.isInstance(error)) {
            // An aborted turn is not the provider's fault.
            if (!(error instanceof Error && error.name === 'AbortError')) meter.providerErrors.push('network_error');
            throw error;
          }
          meter.providerErrors.push(error.statusCode ?? 'network_error');
          throw new APICallError({
            message: 'The provider refused the request',
            url: error.url,
            requestBodyValues: undefined,
            statusCode: error.statusCode,
            isRetryable: false,
          });
        }
        return {
          ...result,
          stream: result.stream.pipeThrough(
            new TransformStream({
              transform(part, controller) {
                if (part.type === 'finish') {
                  meter.inputTokens += part.usage.inputTokens.total ?? 0;
                  meter.outputTokens += part.usage.outputTokens.total ?? 0;
                } else if (part.type === 'error') {
                  meter.providerErrors.push(streamErrorCode(part.error));
                }
                controller.enqueue(part);
              },
            }),
          ),
        };
      },
    },
  });
  return meter;
}
