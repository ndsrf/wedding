/**
 * E2E Test - a removed wedding admin is signed out at once (EXISTING_WEDDING Mode)
 */

import { randomUUID } from 'crypto';
import { test, expect } from '@playwright/test';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';

test.use({ storageState: { cookies: [], origins: [] }, navigationTimeout: 30000 });

test('a removed wedding admin is signed out at once', async ({ page }) => {
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) });
  const email = `removed-${randomUUID()}@example.com`;
  try {
    const seeded = await prisma.weddingAdmin.findFirstOrThrow({
      where: { email: process.env.WEDDING_ADMIN_EMAIL || 'admin@example.com' },
      orderBy: { created_at: 'desc' },
    });
    await prisma.weddingAdmin.create({
      data: { name: 'Removed', email, auth_provider: 'GOOGLE', wedding_id: seeded.wedding_id, invited_by: seeded.invited_by },
    });

    await page.goto('/auth/signin');
    await page.getByLabel(/email|enter your email|e2e login/i).first().fill(email);
    await page.getByRole('button', { name: /sign in|login/i }).first().click();
    await page.waitForURL(/\/admin/);
    expect((await page.request.get('/api/admin/wedding')).status()).toBe(200);

    await prisma.weddingAdmin.deleteMany({ where: { email } });

    expect((await page.request.get('/api/admin/wedding')).status()).toBe(401);
    await page.goto('/admin');
    await expect(page).toHaveURL(/\/auth\/signin/);
    // The sign-in page reads the session, which clears the cookie.
    await expect
      .poll(async () => (await page.context().cookies()).some((c) => c.name.includes('session-token')))
      .toBe(false);
  } finally {
    await prisma.weddingAdmin.deleteMany({ where: { email } });
    await prisma.$disconnect();
  }
});
