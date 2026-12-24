/**
 * E2E Test - NupciBot approvals (EXISTING_WEDDING Mode)
 *
 * Only the chat endpoint is stubbed, standing in for the model: it stores a
 * proposal the way the RSVP tool would. Listing, confirming and the database
 * writes are real.
 */

import { randomUUID } from 'crypto';
import { test, expect } from '@playwright/test';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { navigateToAdminPage } from '../helpers';

test.use({
  storageState: 'playwright/.auth/wedding-admin.json',
  navigationTimeout: 30000,
});

const adminEmail = process.env.WEDDING_ADMIN_EMAIL || 'admin@example.com';

let prisma: PrismaClient;
let weddingId: string;
let adminId: string;
const familyIds: string[] = [];

test.beforeAll(async () => {
  prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) });
  // The same row the session is built from.
  const admin = await prisma.weddingAdmin.findFirstOrThrow({
    where: { email: adminEmail },
    orderBy: { created_at: 'desc' },
  });
  adminId = admin.id;
  weddingId = admin.wedding_id;
});

test.afterAll(async () => {
  await prisma.agentActionProposal.deleteMany({ where: { wedding_id: weddingId, actor_id: { in: [adminId, 'apikey:e2e'] } } });
  await prisma.family.deleteMany({ where: { id: { in: familyIds } } });
  await prisma.$disconnect();
});

/** A family with one pending guest, and a proposal to mark them as attending. */
async function seedProposal(name: string, channel: 'web' | 'mcp', conversationId: string | null) {
  const family = await prisma.family.create({
    data: {
      wedding_id: weddingId,
      name,
      magic_token: randomUUID(),
      members: { create: [{ name: `${name} Guest`, type: 'ADULT' }] },
    },
    include: { members: true },
  });
  familyIds.push(family.id);
  const [member] = family.members;
  const proposal = await prisma.agentActionProposal.create({
    data: {
      tool_name: 'update_family_rsvp',
      tool_version: 1,
      wedding_id: weddingId,
      actor_id: channel === 'mcp' ? 'apikey:e2e' : adminId,
      actor_role: 'wedding_admin',
      channel,
      conversation_id: conversationId,
      payload: {
        familyId: family.id,
        members: [{ id: member.id, name: member.name, expectedAttending: null, attending: true }],
      },
      preview: {
        kind: 'update_family_rsvp',
        subject: name,
        changes: [
          {
            label: member.name,
            from: { type: 'attendance', value: 'pending' },
            to: { type: 'attendance', value: 'yes' },
          },
        ],
      },
      expires_at: new Date(Date.now() + 15 * 60 * 1000),
    },
  });
  return { proposalId: proposal.id, memberId: member.id };
}

const attending = async (memberId: string) =>
  (await prisma.familyMember.findUniqueOrThrow({ where: { id: memberId } })).attending;

const status = async (proposalId: string) =>
  (await prisma.agentActionProposal.findUniqueOrThrow({ where: { id: proposalId } })).status;

test.describe('NupciBot approvals - EXISTING_WEDDING Mode', () => {
  test('confirms a change proposed in the chat', async ({ page }) => {
    let seeded: Awaited<ReturnType<typeof seedProposal>> | undefined;
    await page.route('**/api/admin/nupcibot/chat', async (route) => {
      const { conversationId } = route.request().postDataJSON();
      seeded = await seedProposal('E2E Approval', 'web', conversationId);
      await route.fulfill({ contentType: 'text/plain', body: 'This change is waiting for your approval.' });
    });
    await navigateToAdminPage(page, '/admin');

    await page.getByRole('button', { name: 'NupciBot' }).click();
    // The first input of the menu screen opens the chat.
    const input = page.getByPlaceholder(/ask me anything|pregúnta/i);
    await input.fill('Mark the E2E Approval family as attending');
    await input.press('Enter');

    const card = page.getByTestId('proposal-card');
    await expect(card).toContainText('E2E Approval Guest');
    expect(await attending(seeded!.memberId)).toBeNull();

    // Pending cards survive a reload.
    await page.reload();
    await expect(card).toHaveAttribute('data-status', 'PENDING');

    // And closing the chat.
    await page.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(card).toBeHidden();
    await page.getByRole('button', { name: 'NupciBot' }).click();

    await card.getByRole('button', { name: /confirm/i }).click();
    await expect(card).toHaveAttribute('data-status', 'EXECUTED');
    expect(await attending(seeded!.memberId)).toBe(true);
    expect(await status(seeded!.proposalId)).toBe('EXECUTED');
  });

  test('cancels from the approval page, which never commits on load', async ({ page }) => {
    const { proposalId, memberId } = await seedProposal('E2E Link', 'mcp', null);

    await page.goto(`/nupcibot/approvals/${proposalId}`);
    const card = page.getByTestId('proposal-card');
    await expect(card).toHaveAttribute('data-status', 'PENDING');
    expect(await status(proposalId)).toBe('PENDING');

    await card.getByRole('button', { name: /cancel/i }).click();
    await expect(card).toHaveAttribute('data-status', 'REJECTED');
    expect(await status(proposalId)).toBe('REJECTED');
    expect(await attending(memberId)).toBeNull();
  });

  test('asks to sign in and comes back to the approval page', async ({ browser, baseURL }) => {
    const { proposalId } = await seedProposal('E2E Sign In', 'mcp', null);
    const context = await browser.newContext({ baseURL, storageState: { cookies: [], origins: [] } });
    const page = await context.newPage();

    await page.goto(`/nupcibot/approvals/${proposalId}`);
    await expect(page).toHaveURL(/\/auth\/signin\?callbackUrl=/);
    await page.getByLabel(/e2e login/i).fill(adminEmail);
    await page.getByRole('button', { name: /sign in as e2e user/i }).click();

    await expect(page).toHaveURL(new RegExp(`/nupcibot/approvals/${proposalId}$`));
    await expect(page.getByTestId('proposal-card')).toContainText('E2E Sign In');
    await context.close();
  });
});
