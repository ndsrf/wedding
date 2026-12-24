/**
 * MCP view of the NupciBot tool registry: the tools/list payload, the tool
 * context for an API key and the approval link. Separate from the route files because Next.js only
 * lets those export route handlers and config.
 */

import type { ApiKeyContext } from '@/lib/auth/api-key';
import { toolInputJsonSchema, toolsForRole } from './agent/registry';
import type { PendingApprovalResult } from './agent/types';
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

/** What an MCP client gets for a pending proposal. The chat model never gets this link. */
export function withApprovalLink(output: unknown): PendingApprovalResult & { approvalUrl: string } {
  const pending = output as PendingApprovalResult;
  const appUrl = (process.env.APP_URL || 'http://localhost:3000').replace(/\/$/, '');
  return {
    ...pending,
    approvalUrl: `${appUrl}/nupcibot/approvals/${encodeURIComponent(pending.proposalId)}`,
    message:
      'Nothing has been changed yet. Show the user approvalUrl: they must open it, sign in and approve or reject the ' +
      `change there before ${pending.expiresAt}. You cannot approve it yourself. Do not say it is done.`,
  };
}
