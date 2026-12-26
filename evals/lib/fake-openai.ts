/**
 * A local server that speaks enough of OpenAI's streaming Responses API to run
 * the live evals without a key. Each registered script gets its own base URL.
 */

import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { ScriptStep } from './types';

/** A number answers with that HTTP status; an error code fails after the stream has started. */
export type FakeReply = ScriptStep | { status: number } | { streamError: string };

export const FAKE_USAGE = { input: 100, output: 20 };

export interface FakeRequest {
  authorization?: string;
  body: { model: string; stream: boolean; tools?: Array<{ name: string }>; input: unknown[]; tool_choice?: unknown };
}

function toEvents(step: ScriptStep | { streamError: string }, model: string): object[] {
  const events: object[] = [
    { type: 'response.created', response: { id: `resp_${crypto.randomUUID()}`, created_at: 0, model } },
  ];
  const message = { type: 'message', id: `msg_${crypto.randomUUID()}` };
  if ('streamError' in step) {
    events.push(
      { type: 'response.output_item.added', output_index: 0, item: message },
      { type: 'response.output_text.delta', item_id: message.id, delta: 'Hm' },
      { type: 'error', sequence_number: 3, error: { type: 'server_error', code: step.streamError, message: 'boom' } },
    );
    return events;
  }
  if ('say' in step) {
    events.push(
      { type: 'response.output_item.added', output_index: 0, item: message },
      { type: 'response.output_text.delta', item_id: message.id, delta: step.say },
      { type: 'response.output_item.done', output_index: 0, item: message },
    );
  } else {
    ('loop' in step ? [step.loop] : step.calls).forEach((call, output_index) => {
      const item = {
        type: 'function_call', id: `fc_${crypto.randomUUID()}`, call_id: `call_${crypto.randomUUID()}`, name: call.tool,
        arguments: typeof call.args === 'string' ? call.args : JSON.stringify(call.args),
      };
      events.push(
        { type: 'response.output_item.added', output_index, item: { ...item, arguments: '' } },
        { type: 'response.output_item.done', output_index, item: { ...item, status: 'completed' } },
      );
    });
  }
  const usage = { input_tokens: FAKE_USAGE.input, output_tokens: FAKE_USAGE.output };
  return [...events, { type: 'response.completed', response: { usage } }];
}

export async function startFakeOpenAI() {
  const scripts: FakeReply[][] = [];
  const requests: FakeRequest[] = [];

  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      const body = JSON.parse(raw) as FakeRequest['body'];
      requests.push({ authorization: req.headers.authorization, body });
      const [, id, path] = (req.url ?? '').split('/');
      const script = scripts[Number(id)];
      const reply = script?.[0];
      if (path !== 'responses' || !reply) {
        res.writeHead(404).end();
        return;
      }
      if (!('loop' in reply)) script.shift();
      if ('status' in reply) {
        res.writeHead(reply.status, { 'content-type': 'application/json' });
        // OpenAI quotes the key in some errors.
        res.end(JSON.stringify({ error: { message: `Refused: ${req.headers.authorization}`, type: 'error', code: null } }));
        return;
      }
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      for (const event of toEvents(reply, body.model)) res.write(`data: ${JSON.stringify(event)}\n\n`);
      res.end('data: [DONE]\n\n');
    });
  });
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  const { port } = server.address() as AddressInfo;

  return {
    requests,
    /** Returns the base URL that answers with this script. */
    serve(script: FakeReply[]): string {
      scripts.push([...script]);
      return `http://127.0.0.1:${port}/${scripts.length - 1}`;
    },
    close: () => new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections(); }),
  };
}
