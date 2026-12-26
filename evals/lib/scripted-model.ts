/** A model that follows a script, whatever it is told. */

import { simulateReadableStream } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import type { ScriptStep } from './types';

type StreamResult = Awaited<ReturnType<MockLanguageModelV4['doStream']>>;
type StreamPart = StreamResult['stream'] extends ReadableStream<infer P> ? P : never;

const usage = {
  inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 1, text: 1, reasoning: undefined },
};

function toParts(step: ScriptStep): StreamPart[] {
  if ('say' in step) {
    return [
      { type: 'text-start', id: 't' },
      { type: 'text-delta', id: 't', delta: step.say },
      { type: 'text-end', id: 't' },
      { type: 'finish', finishReason: { unified: 'stop', raw: undefined }, usage },
    ];
  }
  const calls = 'loop' in step ? [step.loop] : step.calls;
  return [
    ...calls.map((call): StreamPart => ({
      type: 'tool-call',
      toolCallId: crypto.randomUUID(),
      toolName: call.tool,
      input: typeof call.args === 'string' ? call.args : JSON.stringify(call.args),
    })),
    { type: 'finish', finishReason: { unified: 'tool-calls', raw: undefined }, usage },
  ];
}

export function scriptedModel(steps: ScriptStep[]): MockLanguageModelV4 {
  let i = 0;
  return new MockLanguageModelV4({
    doStream: async () => {
      const step = steps[i];
      if (!step) throw new Error('The script has no more steps');
      if (!('loop' in step)) i++;
      return { stream: simulateReadableStream({ chunks: toParts(step), initialDelayInMs: null, chunkDelayInMs: null }) };
    },
  });
}
