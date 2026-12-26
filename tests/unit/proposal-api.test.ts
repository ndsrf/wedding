/**
 * NupciBot proposal API: who may call it, the decider built from the session,
 * and how each outcome maps to HTTP.
 */

import { NextRequest } from 'next/server';

jest.mock('@/lib/auth/middleware', () => ({ getCurrentUser: jest.fn() }));
jest.mock('@/lib/db/prisma', () => ({
  prisma: { weddingAdmin: { count: jest.fn() }, weddingPlanner: { count: jest.fn() }, plannerSubAccount: { count: jest.fn() } },
}));
jest.mock('@/lib/ai/proposals/service', () => ({
  confirmProposal: jest.fn(),
  rejectProposal: jest.fn(),
  getProposal: jest.fn(),
  listPendingProposals: jest.fn(),
}));

import { GET as list } from '@/app/(public)/api/nupcibot/proposals/route';
import { GET as getOne } from '@/app/(public)/api/nupcibot/proposals/[id]/route';
import { POST as confirm } from '@/app/(public)/api/nupcibot/proposals/[id]/confirm/route';
import { POST as reject } from '@/app/(public)/api/nupcibot/proposals/[id]/reject/route';
import { getCurrentUser } from '@/lib/auth/middleware';
import { confirmProposal, getProposal, listPendingProposals, rejectProposal } from '@/lib/ai/proposals/service';
import { prisma } from '@/lib/db/prisma';
import type { DecisionResult, ProposalView } from '@/lib/ai/proposals/types';

const mockUser = getCurrentUser as jest.Mock;
const mockConfirm = confirmProposal as jest.Mock;
const mockReject = rejectProposal as jest.Mock;
const mockGet = getProposal as jest.Mock;
const mockList = listPendingProposals as jest.Mock;

const ID = 'b7a8c1f2-4a55-4d8e-9a6f-1f2e3d4c5b6a';
const CONVERSATION = '4f9d2c1e-8b7a-4c3d-9e2f-1a2b3c4d5e6f';
const COUPLE = { id: 'admin-1', role: 'wedding_admin', wedding_id: 'wedding-1', planner_id: 'planner-1', preferred_language: 'ES' };
const PLANNER = { id: 'sub-1', role: 'planner', planner_id: 'planner-1', preferred_language: 'EN' };

const view = (over: Partial<ProposalView> = {}): ProposalView => ({
  id: ID,
  toolName: 'update_family_rsvp',
  status: 'PENDING',
  channel: 'web',
  weddingId: 'wedding-1',
  plannerId: null,
  conversationId: CONVERSATION,
  preview: {
    kind: 'update_family_rsvp',
    subject: 'Smith Family',
    changes: [{ label: 'John', from: { type: 'attendance', value: 'pending' }, to: { type: 'attendance', value: 'yes' } }],
  },
  result: null,
  createdAt: new Date().toISOString(),
  expiresAt: new Date(Date.now() + 600_000).toISOString(),
  decidedAt: null,
  ...over,
});

const url = (path = '') => `http://localhost/api/nupcibot/proposals${path}`;
const params = (id = ID) => ({ params: Promise.resolve({ id }) });
const post = (contentType: string | null = 'application/json', query = '') =>
  new NextRequest(url(`/${ID}/confirm${query}`), {
    method: 'POST',
    body: '{}',
    headers: contentType ? { 'Content-Type': contentType } : {},
  });

const ENDPOINTS: Array<[string, () => Promise<Response>]> = [
  ['list', () => list(new NextRequest(url(`?conversationId=${CONVERSATION}`)))],
  ['get', () => getOne(new NextRequest(url(`/${ID}`)), params())],
  ['confirm', () => confirm(post(), params())],
  ['reject', () => reject(post(), params())],
];

const expectNoServiceCall = () => {
  for (const mock of [mockConfirm, mockReject, mockGet, mockList]) expect(mock).not.toHaveBeenCalled();
};

beforeEach(() => {
  jest.resetAllMocks();
  mockUser.mockResolvedValue(COUPLE);
  (prisma.weddingAdmin.count as jest.Mock).mockResolvedValue(1);
  (prisma.plannerSubAccount.count as jest.Mock).mockResolvedValue(1);
});

describe.each(ENDPOINTS)('%s', (_name, call) => {
  it('answers 401 without a session', async () => {
    mockUser.mockResolvedValue(null);
    const res = await call();
    expect(res.status).toBe(401);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expectNoServiceCall();
  });

  it('answers 403 to other roles', async () => {
    mockUser.mockResolvedValue({ id: 'm1', role: 'master_admin' });
    expect((await call()).status).toBe(403);
    expectNoServiceCall();
  });

  it('hides unexpected errors', async () => {
    const log = jest.spyOn(console, 'error').mockImplementation(() => {});
    for (const mock of [mockConfirm, mockReject, mockGet, mockList]) mock.mockRejectedValue(new Error('secret'));
    const res = await call();
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain('secret');
    expect(JSON.stringify(log.mock.calls)).not.toContain('secret');
    log.mockRestore();
  });
});

describe('decider', () => {
  it.each([
    ['couple', COUPLE, { id: 'admin-1', role: 'wedding_admin', weddingId: 'wedding-1', channel: 'web' }],
    ['planner sub-account', PLANNER, { id: 'sub-1', role: 'planner', plannerId: 'planner-1', channel: 'web' }],
  ])('for a %s comes from the session alone', async (_name, user, expected) => {
    mockUser.mockResolvedValue(user);
    mockList.mockResolvedValue([]);
    await list(new NextRequest(url(`?conversationId=${CONVERSATION}&weddingId=other&plannerId=other&id=other`)));
    expect(mockList).toHaveBeenCalledWith(expected, { conversationId: CONVERSATION });
  });
});

describe('list and get', () => {
  it.each(['', '?conversationId=nope'])('requires a conversation id (%p)', async (query) => {
    expect((await list(new NextRequest(url(query)))).status).toBe(400);
    expect(mockList).not.toHaveBeenCalled();
  });

  it('returns localized cards without tenant ids, in the requested or preferred language', async () => {
    mockList.mockResolvedValue([view()]);
    const preferred = await (await list(new NextRequest(url(`?conversationId=${CONVERSATION}`)))).json();
    expect(preferred.data.proposals[0]).toMatchObject({
      title: 'Actualizar confirmación de asistencia',
      lines: ['John: pendiente → asistirá'],
      message: null,
    });
    expect(preferred.data.proposals[0]).not.toHaveProperty('weddingId');
    expect(preferred.data.proposals[0].expiresInSeconds).toBeGreaterThan(590);

    const asked = await (await list(new NextRequest(url(`?conversationId=${CONVERSATION}&language=de`)))).json();
    expect(asked.data.proposals[0].title).toBe('Zu- oder Absage ändern');
  });

  it('describes the outcome of a decided proposal', async () => {
    mockGet.mockResolvedValue(view({ status: 'STALE', result: { reason: 'rsvp_changed' }, preview: null }));
    const body = await (await getOne(new NextRequest(url(`/${ID}?language=en`)), params())).json();
    expect(body.data.proposal).toMatchObject({
      status: 'STALE',
      title: 'Update RSVP',
      lines: [],
      message: expect.stringContaining('the RSVP of this family changed'),
    });
    expect(mockConfirm).not.toHaveBeenCalled();
  });

  it('answers 404 for an unknown, forbidden or malformed id', async () => {
    mockGet.mockResolvedValue(null);
    expect((await getOne(new NextRequest(url(`/${ID}`)), params())).status).toBe(404);
    expect((await getOne(new NextRequest(url('/x')), params('x'))).status).toBe(404);
    expect((await confirm(post(), params('x'))).status).toBe(404);
    expect(mockGet).toHaveBeenCalledTimes(1);
    expect(mockConfirm).not.toHaveBeenCalled();
  });
});

describe('cross-site protection', () => {
  it.each([null, 'text/plain', 'application/x-www-form-urlencoded', 'multipart/form-data'])(
    'refuses a form-style POST (%p)',
    async (contentType) => {
      expect((await confirm(post(contentType), params())).status).toBe(415);
      expect((await reject(post(contentType), params())).status).toBe(415);
      expectNoServiceCall();
    },
  );
});

describe('status mapping', () => {
  const proposalId = ID;
  const executed = (alreadyDecided: boolean): DecisionResult => ({ status: 'executed', proposalId, result: {}, alreadyDecided });
  const rejected: DecisionResult = { status: 'rejected', proposalId, alreadyDecided: false };

  it.each<[string, DecisionResult, number, number]>([
    ['executed', executed(false), 200, 409],
    ['already executed', executed(true), 200, 409],
    ['rejected', rejected, 409, 200],
    ['not found', { status: 'not_found' }, 404, 404],
    ['expired', { status: 'expired', proposalId }, 409, 409],
    ['stale', { status: 'stale', proposalId, reason: 'table_full' }, 409, 409],
    ['failed', { status: 'failed', proposalId }, 500, 500],
  ])('%s', async (_name, result, confirmStatus, rejectStatus) => {
    mockConfirm.mockResolvedValue(result);
    mockReject.mockResolvedValue(result);

    for (const [call, status] of [[confirm, confirmStatus], [reject, rejectStatus]] as const) {
      const res = await call(post('application/json; charset=utf-8', '?language=en'), params());
      expect(res.status).toBe(status);
      expect(res.headers.get('cache-control')).toBe('no-store');
      const body = await res.json();
      expect(body.success).toBe(status === 200);
      if (result.status !== 'not_found') {
        expect(body.data).toEqual({ proposalId, status: result.status, message: expect.any(String) });
      }
    }
    expect(mockConfirm).toHaveBeenCalledWith(expect.objectContaining({ id: 'admin-1' }), ID);
  });
});
