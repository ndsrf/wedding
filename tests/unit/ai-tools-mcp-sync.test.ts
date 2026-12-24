/**
 * buildTools() (AI SDK) and getToolDefs() (MCP tools/list) both derive from the
 * registry. These tests pin that both channels offer the same tools, with the
 * same descriptions and schemas, and that no tool exposes a way to commit.
 */

// Neither getToolDefs() nor buildTools() touches the database at construction
// time (prisma is only called inside a tool's execute()), but tool-handlers.ts
// imports the real prisma singleton, which throws at import time without
// DATABASE_URL. Mock it out so this pure "do the two tool lists agree" check
// doesn't need a real database.
jest.mock('@/lib/db/prisma', () => ({ prisma: {} }));

// The 'ai' package ships an ESM-only dist that Jest's CJS runner can't parse.
// tools.ts only needs tool()/jsonSchema() at construction time (this test never
// calls a tool's execute()), so a minimal pass-through mock is enough.
jest.mock('ai', () => ({
  tool: (def: unknown) => def,
  jsonSchema: (schema: unknown) => schema,
}));

// retrieval.ts transitively imports embeddings.ts -> provider.ts -> the
// @ai-sdk/* packages, which are ESM-only for the same reason as 'ai' above.
jest.mock('@/lib/ai/retrieval', () => ({ retrieveChunks: jest.fn() }));

import { readFileSync } from 'fs';
import { join } from 'path';
import { getToolDefs } from '@/lib/ai/mcp-tool-defs';
import { buildTools } from '@/lib/ai/tools';
import type { ApiKeyContext } from '@/lib/auth/api-key';

const WEDDING_ID = '00000000-0000-0000-0000-000000000001';
const PLANNER_ID = '00000000-0000-0000-0000-000000000002';

function names(defs: { name: string }[]): string[] {
  return [...defs.map((d) => d.name)].sort();
}

describe('mcp route tools/list stays in sync with buildTools()', () => {
  it('advertises exactly the tools buildTools() returns for a wedding_admin', () => {
    const ctx: ApiKeyContext = { key_id: 'key-1', role: 'wedding_admin', wedding_id: WEDDING_ID, planner_id: PLANNER_ID };
    const advertised = names(getToolDefs(ctx));
    const actual = names(Object.keys(buildTools({ role: 'wedding_admin', weddingId: WEDDING_ID, plannerId: PLANNER_ID })).map((name) => ({ name })));

    expect(advertised).toEqual(actual);
  });

  it('advertises exactly the tools buildTools() returns for a planner', () => {
    const ctx: ApiKeyContext = { key_id: 'key-1', role: 'planner', wedding_id: WEDDING_ID, planner_id: PLANNER_ID };
    const advertised = names(getToolDefs(ctx));
    const actual = names(Object.keys(buildTools({ role: 'planner', weddingId: WEDDING_ID, plannerId: PLANNER_ID })).map((name) => ({ name })));

    expect(advertised).toEqual(actual);
  });

  it('never advertises planner-only tools to a wedding_admin', () => {
    const ctx: ApiKeyContext = { key_id: 'key-1', role: 'wedding_admin', wedding_id: WEDDING_ID, planner_id: PLANNER_ID };
    const advertised = names(getToolDefs(ctx));

    expect(advertised).not.toContain('get_planner_weddings');
    expect(advertised).not.toContain('record_invoice_payment');
    expect(advertised).not.toContain('list_invoices');
  });

  it('includes search_knowledge_base for both roles (regression: was missing entirely)', () => {
    expect(names(getToolDefs({ role: 'wedding_admin' }))).toContain('search_knowledge_base');
    expect(names(getToolDefs({ role: 'planner' }))).toContain('search_knowledge_base');
  });

  it.each(['wedding_admin', 'planner'] as const)('gives both channels identical definitions (%s)', (role) => {
    const tools = buildTools({ role, weddingId: WEDDING_ID, plannerId: PLANNER_ID });
    for (const def of getToolDefs({ role })) {
      expect(tools[def.name]).toMatchObject({ description: def.description, inputSchema: def.inputSchema });
    }
  });

  it('never mentions confirm in a schema or description, and accepts no unknown keys', () => {
    for (const def of getToolDefs({ role: 'planner' })) {
      expect(JSON.stringify(def)).not.toMatch(/confirm:|confirm-gated|confirmation_required|"confirm"/i);
      expect(def.inputSchema).toMatchObject({ type: 'object', additionalProperties: false });
    }
  });
});

// The stdio server keeps its own hand-written definitions, and its dependencies
// are not installed here, so its source is checked as text.
describe('mcp-server (stdio)', () => {
  const source = readFileSync(join(process.cwd(), 'mcp-server/src/index.ts'), 'utf8');

  it('has no trace of the old confirm flag', () => {
    expect(source).not.toMatch(/\bconfirm\s*:|confirmation_required|CONFIRM_DESC/);
  });

  it.each(['update_family_rsvp', 'assign_family_to_table', 'record_invoice_payment'])(
    'says that %s needs approval through a link',
    (name) => {
      const definition = source.slice(source.indexOf(`name: '${name}'`)).split('inputSchema')[0];
      expect(definition).toContain('APPROVAL_DESC');
    },
  );
});
