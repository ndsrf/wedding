/**
 * AI SDK adapter for the NupciBot tool registry (agent/registry.ts).
 * Exposes the tools the caller's role may use, all executed by executeTool().
 */

import { jsonSchema, tool, type ToolSet } from 'ai';
import { executeTool, toolInputJsonSchema, toolsForRole, type ExecuteToolOptions } from './agent/registry';
import type { ToolContext } from './tool-handlers';

export type { ToolContext };

/** Call once per chat turn: the tools it returns share that turn's limits. */
export function buildTools(
  ctx: ToolContext,
  options: Pick<ExecuteToolOptions, 'collector' | 'onExecute'> = {},
): ToolSet {
  const turnUses = new Map<string, number>();
  return Object.fromEntries(
    toolsForRole(ctx.role).map((def) => [
      def.name,
      tool({
        description: def.description,
        // No validator here: executeTool validates, so a bad call is refused and
        // recorded the same way on every channel.
        inputSchema: jsonSchema<unknown>(toolInputJsonSchema(def)),
        execute: async (input, { abortSignal }) =>
          (await executeTool(def.name, ctx, input, { ...options, turnUses, signal: abortSignal })).output,
      }),
    ]),
  );
}
