/**
 * Integration tests - removed and disabled accounts lose their session at once.
 */

import { randomUUID } from 'crypto';
import { NextRequest } from 'next/server';

jest.mock('next-auth', () => ({ __esModule: true, default: () => ({ auth: async () => mockSession }) }));
jest.mock('next-auth/providers/google', () => ({ __esModule: true, default: jest.fn() }));
jest.mock('next-auth/providers/facebook', () => ({ __esModule: true, default: jest.fn() }));
jest.mock('next-auth/providers/credentials', () => ({ __esModule: true, default: jest.fn() }));
jest.mock('@/lib/google-photos/client', () => ({ exchangeCodeForTokens: jest.fn(), createAlbum: jest.fn() }));
jest.mock('@/lib/db/seed', () => ({ seedDatabase: jest.fn() }));
jest.mock('@react-pdf/renderer', () => ({}));
jest.mock('next-intl/server', () => ({ getTranslations: jest.fn(), getLocale: jest.fn() }));

import { GET as googlePhotosCallback } from '@/app/(public)/api/admin/gallery/google-photos/callback/route';
import { POST as seedRoute } from '@/app/(public)/api/admin/seed/route';
import { POST as plannerPdf } from '@/app/api/planner/providers/export-pdf/route';
import { POST as weddingPdf } from '@/app/api/weddings/providers/export-pdf/route';
import { authOptions } from '@/lib/auth/config';
import { prisma } from '@/lib/db/prisma';
import { seedDatabase } from '@/lib/db/seed';
import { exchangeCodeForTokens } from '@/lib/google-photos/client';

let mockSession: { user: object } | null = null;
let plannerId: string;
let weddingId: string;
const masterEmail = `master-${randomUUID()}@test.com`;
const originalMasters = process.env.MASTER_ADMIN_EMAILS;

/** What NextAuth does with the cookie on each session read: null ends the session. */
async function readSession(user: object, lastRoleCheck = Date.now()) {
  const jwt = authOptions.callbacks!.jwt as unknown as (args: object) => Promise<{ user: object } | null>;
  return jwt({ token: { user, lastRoleCheck } });
}

const createPlanner = () =>
  prisma.weddingPlanner.create({
    data: { name: 'Access', email: `access-${randomUUID()}@test.com`, auth_provider: 'GOOGLE', created_by: 'test' },
  });

const createAdmin = (wedding_id: string, email = `couple-${randomUUID()}@test.com`) =>
  prisma.weddingAdmin.create({
    data: { name: 'Couple', email, auth_provider: 'GOOGLE', wedding_id, invited_by: plannerId },
  });

const createWedding = () =>
  prisma.wedding.create({
    data: {
      planner_id: plannerId,
      couple_names: 'Access Test',
      wedding_date: new Date('2027-06-19'),
      wedding_time: '18:00',
      location: 'Test',
      rsvp_cutoff_date: new Date('2027-06-01'),
      created_by: plannerId,
    },
  });

beforeAll(async () => {
  process.env.MASTER_ADMIN_EMAILS = masterEmail;
  ({ id: plannerId } = await createPlanner());
  ({ id: weddingId } = await createWedding());
});

afterAll(async () => {
  if (originalMasters === undefined) delete process.env.MASTER_ADMIN_EMAILS;
  else process.env.MASTER_ADMIN_EMAILS = originalMasters;
  await prisma.wedding.deleteMany({ where: { planner_id: plannerId } });
  await prisma.weddingPlanner.delete({ where: { id: plannerId } });
  await prisma.$disconnect();
});

beforeEach(() => {
  jest.clearAllMocks();
  mockSession = null;
});

describe('a signed-in account', () => {
  it('loses its session when the wedding admin is removed, even with another wedding left', async () => {
    const admin = await createAdmin(weddingId);
    await createAdmin((await createWedding()).id, admin.email);
    const user = { id: admin.id, email: admin.email, role: 'wedding_admin', wedding_id: weddingId, planner_id: plannerId };
    expect(await readSession(user)).toMatchObject({ user });
    await prisma.weddingAdmin.delete({ where: { id: admin.id } });
    expect(await readSession(user)).toBeNull();
    expect(await readSession(user, 0)).toBeNull();
  });

  it('loses its session when the planner is disabled, and so do their sub-accounts', async () => {
    const planner = await createPlanner();
    const sub = await prisma.plannerSubAccount.create({
      data: { company_planner_id: planner.id, email: `sub-${randomUUID()}@test.com`, name: 'Sub', created_by: planner.id },
    });
    const users = [planner, sub].map(({ id, email }) => ({ id, email, role: 'planner', planner_id: planner.id }));
    for (const user of users) expect(await readSession(user)).toMatchObject({ user });
    await prisma.weddingPlanner.update({ where: { id: planner.id }, data: { enabled: false } });
    for (const user of users) expect(await readSession(user)).toBeNull();
    await prisma.weddingPlanner.delete({ where: { id: planner.id } });
  });

  it('loses its session when only the sub-account is disabled', async () => {
    const sub = await prisma.plannerSubAccount.create({
      data: { company_planner_id: plannerId, email: `sub-${randomUUID()}@test.com`, name: 'Sub', created_by: plannerId },
    });
    const user = { id: sub.id, email: sub.email, role: 'planner', planner_id: plannerId };
    expect(await readSession(user)).toMatchObject({ user });
    await prisma.plannerSubAccount.update({ where: { id: sub.id }, data: { enabled: false } });
    expect(await readSession(user)).toBeNull();
  });

  it('loses its session when a master admin leaves the configured list', async () => {
    expect(await readSession({ id: 'm', email: masterEmail, role: 'master_admin' })).not.toBeNull();
    expect(await readSession({ id: 'm', email: 'gone@test.com', role: 'master_admin' })).toBeNull();
  });

  it('stays signed in when the database cannot be reached', async () => {
    const failure = jest.spyOn(prisma.weddingAdmin, 'count').mockRejectedValueOnce(new Error('down'));
    const log = jest.spyOn(console, 'error').mockImplementation(() => {});
    const user = { id: 'x', email: 'x@test.com', role: 'wedding_admin', wedding_id: weddingId };
    expect(await readSession(user)).toMatchObject({ user });
    failure.mockRestore();
    log.mockRestore();
  });
});

describe('routes that only relied on the cookie', () => {
  const post = () => new NextRequest('http://localhost/x', { method: 'POST', body: '{}' });
  const callback = () => {
    const state = Buffer.from(JSON.stringify({ wedding_id: weddingId })).toString('base64');
    return googlePhotosCallback(new NextRequest(`http://localhost/x?code=c&state=${state}`));
  };

  it('refuse a caller whose session ended', async () => {
    expect((await seedRoute()).status).toBe(401);
    expect(seedDatabase).not.toHaveBeenCalled();
    expect((await plannerPdf(post())).status).toBe(401);
    expect((await weddingPdf(post())).status).toBe(401);
    expect((await callback()).headers.get('location')).toContain('error=invalid_state');
    expect(exchangeCodeForTokens).not.toHaveBeenCalled();
  });

  it('let the right accounts through', async () => {
    mockSession = { user: { id: 'a', role: 'wedding_admin', wedding_id: weddingId } };
    expect((await seedRoute()).status).toBe(200);
    // Past the sign-in check, the empty body is what is refused.
    expect((await weddingPdf(post())).status).toBe(400);
    (exchangeCodeForTokens as jest.Mock).mockResolvedValue({});
    expect((await callback()).headers.get('location')).toContain('error=no_refresh_token');
  });

  it('do not connect an album to a wedding of someone else', async () => {
    mockSession = { user: { id: 'a', role: 'wedding_admin', wedding_id: 'other' } };
    expect((await callback()).headers.get('location')).toContain('error=invalid_state');
    expect(exchangeCodeForTokens).not.toHaveBeenCalled();
  });
});
