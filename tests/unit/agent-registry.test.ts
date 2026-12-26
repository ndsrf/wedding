/**
 * The single tool execution path: role and scope refusal for every tool, input
 * validation on both MCP endpoints, retries, timeouts and safe errors.
 */

import { NextRequest } from 'next/server';

jest.mock('@/lib/db/prisma', () => ({ prisma: {} }));
jest.mock('@/lib/auth/api-key', () => ({ validateApiKey: jest.fn() }));
jest.mock('@/lib/ai/retrieval', () => ({ retrieveChunks: jest.fn() }));
jest.mock('@/lib/ai/tool-handlers', () =>
  Object.fromEntries(
    Object.keys(jest.requireActual('@/lib/ai/tool-handlers'))
      .filter((name) => name.startsWith('handle'))
      .map((name) => [name, jest.fn()]),
  ),
);

import { POST as apiMcp } from '@/app/(public)/api/mcp/route';
import { POST as rpcMcp } from '@/app/(public)/mcp/route';
import { executeTool, TOOLS } from '@/lib/ai/agent/registry';
import type { ToolCallRecord } from '@/lib/ai/agent/types';
import * as handlers from '@/lib/ai/tool-handlers';
import type { ToolContext } from '@/lib/ai/tool-handlers';
import { retrieveChunks } from '@/lib/ai/retrieval';
import { validateApiKey } from '@/lib/auth/api-key';

const mocks = handlers as unknown as Record<string, jest.Mock>;
const mockRetrieve = retrieveChunks as jest.Mock;
const mockValidateApiKey = validateApiKey as jest.Mock;

const PLANNER: ToolContext = { role: 'planner', plannerId: 'p1', weddingId: 'w1' };
const COUPLE: ToolContext = { role: 'wedding_admin', plannerId: 'p1', weddingId: 'w1' };

const VALID_INPUT: Record<string, object> = {
  search_knowledge_base: { query: 'quotes' },
  get_guests_by_label: { labelName: 'VIP' },
  update_family_rsvp: { familyName: 'Smith', attending: true },
  assign_family_to_table: { familyName: 'Smith', tableNumber: 4 },
  suggest_tables_for_family: { familyName: 'Smith' },
  add_reminder: { title: 'Book the florist' },
  get_quote_detail: { quoteId: 'q1' },
  record_invoice_payment: { invoiceId: 'i1', amount: 19.99, paymentDate: '2026-01-31' },
};
const inputFor = (name: string) => VALID_INPUT[name] ?? {};

const everyHandler = () =>
  [...Object.values(mocks).filter((fn) => jest.isMockFunction(fn)), mockRetrieve];
const expectNothingRan = () => everyHandler().forEach((fn) => expect(fn).not.toHaveBeenCalled());

beforeEach(() => {
  everyHandler().forEach((fn) => fn.mockReset());
  mockRetrieve.mockResolvedValue([]);
  mockValidateApiKey.mockResolvedValue({ key_id: 'k1', role: 'planner', planner_id: 'p1', wedding_id: 'w1' });
});

describe('role and scope', () => {
  const plannerOnly = TOOLS.filter((t) => !t.roles.includes('wedding_admin')).map((t) => t.name);
  const weddingScoped = TOOLS.filter((t) => t.scope === 'wedding').map((t) => t.name);

  it('covers the expected tools', () => {
    expect(TOOLS).toHaveLength(20);
    expect(plannerOnly).toHaveLength(6);
    expect(weddingScoped).toHaveLength(13);
  });

  it.each(TOOLS.map((t) => t.name))('runs %s for a planner with full context', async (name) => {
    expect((await executeTool(name, PLANNER, inputFor(name))).outcome).toBe('ok');
  });

  it.each(plannerOnly)('refuses %s to a couple even though they carry a plannerId', async (name) => {
    expect((await executeTool(name, COUPLE, inputFor(name))).outcome).toBe('forbidden');
    expectNothingRan();
  });

  it.each(weddingScoped)('refuses %s without a wedding in context', async (name) => {
    expect((await executeTool(name, { role: 'planner', plannerId: 'p1' }, inputFor(name))).outcome).toBe('forbidden');
    expectNothingRan();
  });

  it.each(plannerOnly)('refuses %s to a planner without a plannerId', async (name) => {
    expect((await executeTool(name, { role: 'planner' }, inputFor(name))).outcome).toBe('forbidden');
    expectNothingRan();
  });
});

const INVALID: Array<[string, object, string]> = [
  ['record_invoice_payment', { invoiceId: 'i1', amount: -5, paymentDate: '2026-01-31' }, 'amount'],
  ['record_invoice_payment', { invoiceId: 'i1', amount: 1.005, paymentDate: '2026-01-31' }, 'amount'],
  ['record_invoice_payment', { invoiceId: 'i1', amount: 100000000, paymentDate: '2026-01-31' }, 'amount'],
  ['record_invoice_payment', { invoiceId: 'i1', amount: '10', paymentDate: '2026-01-31' }, 'amount'],
  ['record_invoice_payment', { invoiceId: 'i1', amount: 10, paymentDate: '2026-02-30' }, 'paymentDate'],
  ['record_invoice_payment', { invoiceId: 'i1', amount: 10, paymentDate: '2026-01-31', confirm: true }, 'confirm'],
  ['update_family_rsvp', { familyName: 'Smith', attending: true, confirm: true }, 'confirm'],
  ['assign_family_to_table', { familyName: 'Smith', tableNumber: 1.5 }, 'tableNumber'],
  ['add_reminder', { title: 'x'.repeat(201) }, 'title'],
  ['add_reminder', { title: 'x', dueDateRelative: 'WEDDING_DATE-2 months' }, 'dueDateRelative'],
  ['list_invoices', { status: 'BOGUS' }, 'status'],
  ['get_guests_by_label', { labelName: { contains: '' } }, 'labelName'],
];

function post(url: string, body: unknown) {
  return new NextRequest(url, {
    method: 'POST',
    body: JSON.stringify(body),
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer npci_test' },
  });
}
const callApi = (tool: string, args?: unknown) => apiMcp(post('http://localhost/api/mcp', { tool, args }));
const callRpc = async (params: unknown) =>
  (await rpcMcp(post('http://localhost/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params }))).json();

describe('/api/mcp', () => {
  it.each(INVALID)('answers 400 for %s %j', async (tool, args, field) => {
    const res = await callApi(tool, args);
    expect(res.status).toBe(400);
    expect((await res.json()).error).toContain(field);
    expectNothingRan();
  });

  it.each(['nope', 'constructor', '__proto__'])('answers 404 for the unknown tool %s', async (tool) => {
    const res = await callApi(tool);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: `Unknown tool: ${tool}` });
  });

  it('answers 403 when the key may not use the tool', async () => {
    mockValidateApiKey.mockResolvedValue({ key_id: 'k1', role: 'wedding_admin', planner_id: 'p1', wedding_id: 'w1' });
    expect((await callApi('list_invoices')).status).toBe(403);
  });

  it('serves search_knowledge_base', async () => {
    mockRetrieve.mockResolvedValue([{ content: 'c', sourceName: 's', docType: 'SYSTEM_MANUAL', score: 0.1 }]);
    const res = await callApi('search_knowledge_base', { query: 'quotes' });
    expect(await res.json()).toEqual([{ content: 'c', sourceName: 's' }]);
    expect(mockRetrieve).toHaveBeenCalledWith({ query: 'quotes', weddingId: 'w1', plannerId: 'p1', role: 'planner' });
  });

  it('passes the key as the actor', async () => {
    mocks.handleGetGuestList.mockResolvedValue([]);
    await callApi('get_guest_list');
    expect(mocks.handleGetGuestList).toHaveBeenCalledWith(
      expect.objectContaining({ actor: { id: 'apikey:k1', channel: 'mcp' } }),
    );
  });

  it('answers 500 without leaking the error', async () => {
    const log = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    mocks.handleGetGuestList.mockRejectedValue(new Error('column families.secret of ana@example.com'));
    const res = await callApi('get_guest_list');
    expect(res.status).toBe(500);
    expect(await res.text()).not.toContain('secret');
    expect(JSON.stringify(log.mock.calls)).not.toContain('secret');
    log.mockRestore();
  });
});

describe('/mcp tools/call', () => {
  it.each(INVALID)('returns isError for %s %j', async (name, args, field) => {
    const { result } = await callRpc({ name, arguments: args });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain(field);
    expectNothingRan();
  });

  it('keeps the JSON-RPC shapes', async () => {
    mocks.handleGetGuestList.mockResolvedValue([{ name: 'Smith' }]);
    expect((await callRpc({ name: 'get_guest_list' })).result).toEqual({
      content: [{ type: 'text', text: JSON.stringify([{ name: 'Smith' }], null, 2) }],
    });
    expect((await callRpc({ name: 'nope' })).result).toEqual({
      content: [{ type: 'text', text: 'Unknown tool: nope' }],
      isError: true,
    });
    expect((await callRpc(undefined)).error.code).toBe(-32602);
  });
});

describe('execution', () => {
  const dropped = () => Object.assign(new Error('db down'), { code: 'P1001' });
  let log: jest.SpyInstance;
  beforeEach(() => { log = jest.spyOn(console, 'error').mockImplementation(() => undefined); });
  afterEach(() => log.mockRestore());

  it('retries a read once on a connection error', async () => {
    mocks.handleGetGuestList.mockRejectedValueOnce(dropped()).mockResolvedValue([]);
    expect((await executeTool('get_guest_list', COUPLE, {})).outcome).toBe('ok');
    mocks.handleGetGuestList.mockReset().mockRejectedValue(dropped());
    expect((await executeTool('get_guest_list', COUPLE, {})).outcome).toBe('exception');
    expect(mocks.handleGetGuestList).toHaveBeenCalledTimes(2);
  });

  it('does not retry a read on other errors', async () => {
    mocks.handleGetGuestList.mockRejectedValue(new Error('bug'));
    await executeTool('get_guest_list', COUPLE, {});
    expect(mocks.handleGetGuestList).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['add_reminder', 'handleAddReminder'],
    ['update_family_rsvp', 'handleUpdateFamilyRsvp'],
    ['assign_family_to_table', 'handleAssignFamilyToTable'],
    ['record_invoice_payment', 'handleRecordInvoicePayment'],
  ])('never retries %s', async (name, handler) => {
    mocks[handler].mockRejectedValue(dropped());
    expect((await executeTool(name, PLANNER, inputFor(name))).outcome).toBe('exception');
    expect(mocks[handler]).toHaveBeenCalledTimes(1);
  });

  it('stops waiting at the timeout, and does not start when already aborted', async () => {
    mocks.handleGetGuestList.mockReturnValue(new Promise(() => undefined));
    expect((await executeTool('get_guest_list', COUPLE, {}, { timeoutMs: 20 })).outcome).toBe('exception');
    expect((await executeTool('add_reminder', COUPLE, { title: 'x' }, { signal: AbortSignal.abort() })).outcome).toBe('exception');
    expect(mocks.handleAddReminder).not.toHaveBeenCalled();
  });

  it('records every call and classifies its outcome', async () => {
    const collector: ToolCallRecord[] = [];
    const run = (name: string, ctx: ToolContext, input: unknown) => executeTool(name, ctx, input, { collector });
    mocks.handleSuggestTablesForFamily.mockResolvedValue({ status: 'success' });
    mocks.handleGetGuestsByLabel.mockResolvedValue({ error: 'not found' });
    mocks.handleUpdateFamilyRsvp.mockResolvedValue({ status: 'pending_approval', proposalId: 'x' });
    await run('suggest_tables_for_family', COUPLE, { familyName: ' Smith ' });
    await run('get_guests_by_label', COUPLE, { labelName: 'VIP' });
    await run('update_family_rsvp', COUPLE, { familyName: 'Smith', attending: false });
    await run('get_quote_detail', COUPLE, { quoteId: 'q' });
    await run('get_quote_detail', PLANNER, {});
    expect(collector.map((r) => r.outcome)).toEqual(['ok', 'tool_error', 'pending_approval', 'forbidden', 'invalid_input']);
    expect(collector[0]).toMatchObject({ input: { familyName: 'Smith', topN: 3 }, output: { status: 'success' } });
  });
});

describe('approval links', () => {
  const pending = {
    status: 'pending_approval',
    proposalId: 'prop-1',
    preview: { kind: 'update_family_rsvp', subject: 'Smith', changes: [] },
    expiresAt: '2026-12-24T12:15:00.000Z',
    message: 'for the model',
  };
  const originalUrl = process.env.APP_URL;
  beforeEach(() => {
    process.env.APP_URL = 'https://nupci.test/';
    mocks.handleUpdateFamilyRsvp.mockResolvedValue(pending);
  });
  afterEach(() => {
    if (originalUrl === undefined) delete process.env.APP_URL;
    else process.env.APP_URL = originalUrl;
  });

  const expectLink = (result: unknown) =>
    expect(result).toEqual({
      ...pending,
      approvalUrl: 'https://nupci.test/nupcibot/approvals/prop-1',
      message: expect.stringMatching(/Show the user approvalUrl.*2026-12-24T12:15:00\.000Z/),
    });
  const post = (url: string, body: object) =>
    new NextRequest(url, { method: 'POST', headers: { Authorization: 'Bearer npci_x' }, body: JSON.stringify(body) });
  const args = { familyName: 'Smith', attending: true };

  it('are returned by /api/mcp', async () => {
    const res = await apiMcp(post('http://localhost/api/mcp', { tool: 'update_family_rsvp', args }));
    expect(res.status).toBe(200);
    expectLink(await res.json());
  });

  it('are returned by /mcp', async () => {
    const params = { name: 'update_family_rsvp', arguments: args };
    const res = await rpcMcp(post('http://localhost/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params }));
    const { result } = await res.json();
    expect(result.isError).toBeUndefined();
    expectLink(JSON.parse(result.content[0].text));
  });

  it('are not part of what the chat model gets', async () => {
    const { output } = await executeTool('update_family_rsvp', COUPLE, args);
    expect(output).toEqual(pending);
  });
});
