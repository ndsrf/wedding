// @vitest-environment jsdom
import { createElement } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, expect, it, vi } from 'vitest';
import AdminAccountClient from '@/components/admin/AdminAccountClient';
import messages from '@/messages/en/common.json';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it.each([
  [409, messages.planner.admins.phoneAlreadyRegistered],
  [500, messages.admin.account.saveError],
])('explains a %i when saving the profile', async (status, text) => {
  vi.stubGlobal('fetch', async () => new Response('{}', { status }));
  const props = {
    admin: { id: 'a', name: 'Ana', email: 'ana@test.com', phone: '+34600000000' },
    contract: null, quote: null, invoices: [], paymentSchedule: [],
    plannerPayment: { bank_account: null, accepts_bizum: false, accepts_revolut: false, phone: null },
  };
  render(createElement(NextIntlClientProvider, {
    locale: 'en', messages, timeZone: 'UTC', children: createElement(AdminAccountClient, props),
  }));
  fireEvent.click(screen.getByRole('button', { name: /save/i }));
  expect(await screen.findByText(text)).toBeTruthy();
});
