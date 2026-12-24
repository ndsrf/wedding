/**
 * MCP view of the NupciBot tool registry: the tools/list payload and the tool
 * context for an API key. Separate from the route files because Next.js only
 * lets those export route handlers and config.
 */

import type { ApiKeyContext } from '@/lib/auth/api-key';
import { toolInputJsonSchema, toolsForRole } from './agent/registry';
import type { ToolContext } from './tool-handlers';

export function getToolDefs(ctx: Pick<ApiKeyContext, 'role'>) {
  return toolsForRole(ctx.role).map((def) => ({
    name: def.name,
    description: def.description,
    inputSchema: toolInputJsonSchema(def),
  }));
}

export function apiKeyToolContext(key: ApiKeyContext): ToolContext {
  return {
    role: key.role,
    weddingId: key.wedding_id,
    plannerId: key.planner_id,
    actor: { id: `apikey:${key.key_id}`, channel: 'mcp' },
  };
}
