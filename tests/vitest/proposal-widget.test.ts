// @vitest-environment jsdom
/**
 * The NupciBot widget's approval cards, with real translations and a stubbed
 * network. Runs under vitest, which has the jsdom environment.
 */

import { createElement } from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NupciBot } from '@/components/shared/NupciBot';
import messages from '@/messages/en/common.json';

const router = { push: vi.fn(), refresh: vi.fn() };
vi.mock('next/navigation', () => ({ useRouter: () => router }));
vi.mock('next-auth/react', () => ({ useSession: () => ({ data: { user: { name: 'Ana' } } }) }));

const STORAGE_KEY = 'nupcibot_admin_state';
const PROPOSAL_ID = 'b7a8c1f2-4a55-4d8e-9a6f-1f2e3d4c5b6a';

const card = (over: object = {}) => ({
  id: PROPOSAL_ID,
  status: 'PENDING',
  title: 'Update RSVP',
  subject: 'Smith Family',
  lines: ['John: pending → attending'],
  warnings: ['Not found in this family: Zoe'],
  expiresAt: new Date(Date.now() + 900_000).toISOString(),
  expiresInSeconds: 900,
  message: null,
  ...over,
});

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const decided = (status: string, message: string, code = 200) =>
  json({ success: code === 200, data: { proposalId: PROPOSAL_ID, status, message } }, code);

type Handler = () => Response | Promise<Response>;
let chat: Handler;
let list: Handler;
let decide: Handler;
let single: Handler;
const fetchMock = vi.fn(async (input: string, _init?: RequestInit) => {
  if (input.endsWith('/chat')) return chat();
  if (input.includes('/confirm?') || input.includes('/reject?')) return decide();
  return input.startsWith(`/api/nupcibot/proposals/${PROPOSAL_ID}?`) ? single() : list();
});

const calls = (part: string) => fetchMock.mock.calls.filter(([url]) => url.includes(part));
const saved = () => JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? 'null');

function open(state: object = {}) {
  sessionStorage.setItem(STORAGE_KEY, JSON.stringify({ isOpen: true, screen: 'chat', chatHistory: [], ...state }));
  return render(
    createElement(NextIntlClientProvider, { locale: 'en', messages, timeZone: 'UTC', children: createElement(NupciBot) }),
  );
}

function ask(text = 'Mark the Smiths as attending') {
  const input = screen.getByPlaceholderText('Type a question...');
  fireEvent.change(input, { target: { value: text } });
  fireEvent.keyDown(input, { key: 'Enter' });
}

beforeEach(() => {
  chat = () => new Response('It is waiting for your approval.', { headers: { 'Content-Type': 'text/plain' } });
  list = () => json({ success: true, data: { proposals: [card()] } });
  decide = () => decided('executed', 'The change has been applied.');
  single = () => json({ success: true, data: { proposal: card({ status: 'EXPIRED', message: 'It expired.' }) } });
  vi.stubGlobal('fetch', fetchMock);
  Element.prototype.scrollIntoView = vi.fn();
});

afterEach(() => {
  cleanup();
  sessionStorage.clear();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('NupciBot approval cards', () => {
  it('sends a conversation id and shows the pending proposal under the reply', async () => {
    open();
    ask();

    const group = await screen.findByRole('group', { name: 'Update RSVP' });
    expect(within(group).getByText('Smith Family')).toBeTruthy();
    expect(within(group).getByText('John: pending → attending')).toBeTruthy();
    expect(within(group).getByText('⚠ Not found in this family: Zoe')).toBeTruthy();
    expect(within(group).getByText(/Expires in 1[45]:\d\d/)).toBeTruthy();

    const { conversationId } = JSON.parse(String(calls('/chat')[0][1]?.body));
    expect(conversationId).toMatch(/^[0-9a-f-]{36}$/);
    expect(saved().conversationId).toBe(conversationId);
    expect(calls('?conversationId=')[0][0]).toContain(`conversationId=${conversationId}&language=en`);
  });

  it('applies once on a double click, then refreshes and records the outcome in the history', async () => {
    let release!: (response: Response) => void;
    decide = () => new Promise<Response>((resolve) => (release = resolve));
    open();
    ask();

    const confirm = await screen.findByRole('button', { name: 'Confirm' });
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    expect(screen.getByRole('button', { name: 'Confirming…' })).toHaveProperty('disabled', true);
    expect(screen.getByRole('button', { name: 'Cancel' })).toHaveProperty('disabled', true);
    release(decided('executed', 'The change has been applied.'));

    await waitFor(() => expect(router.refresh).toHaveBeenCalledOnce());
    expect(calls('/confirm')).toHaveLength(1);
    expect(calls('/confirm')[0][1]).toMatchObject({ method: 'POST', headers: { 'Content-Type': 'application/json' } });
    const group = screen.getByRole('group', { name: 'Update RSVP' });
    expect(within(group).getByRole('status').textContent).toBe('The change has been applied.');
    expect(document.activeElement).toBe(within(group).getByRole('status'));
    expect(within(group).queryByRole('button')).toBeNull();
    await waitFor(() =>
      expect(saved().chatHistory.at(-1)).toEqual({
        role: 'assistant',
        content: 'Update RSVP (Smith Family): The change has been applied.',
      }),
    );

    // The next turn tells the model, and the outcome does not use up a question.
    list = () => json({ success: true, data: { proposals: [] } });
    ask('And now?');
    await waitFor(() => expect(calls('/chat')).toHaveLength(2));
    const { history } = JSON.parse(String(calls('/chat')[1][1]?.body));
    expect(history.at(-1).content).toContain('The change has been applied.');
    expect(history.filter((m: { role: string }) => m.role === 'user')).toHaveLength(1);
  });

  it.each([
    ['REJECTED', 'Cancel', () => decided('rejected', 'Cancelled. Nothing was changed.')],
    ['EXPIRED', 'Confirm', () => decided('expired', 'It expired.', 409)],
    ['STALE', 'Confirm', () => decided('stale', 'The data changed.', 409)],
    ['FAILED', 'Confirm', () => decided('failed', 'It failed.', 500)],
  ])('shows the final state %s without refreshing', async (status, button, response) => {
    decide = response;
    open();
    ask();
    fireEvent.click(await screen.findByRole('button', { name: button }));

    await waitFor(() => expect(screen.getByTestId('proposal-card').dataset.status).toBe(status));
    expect(screen.queryByRole('button', { name: button })).toBeNull();
    expect(router.refresh).not.toHaveBeenCalled();
  });

  it('lets the user try again after a network error', async () => {
    decide = () => {
      throw new TypeError('offline');
    };
    open();
    ask();
    fireEvent.click(await screen.findByRole('button', { name: 'Confirm' }));

    await screen.findByText('That did not work. Please try again.');
    expect(screen.getByRole('button', { name: 'Confirm' })).toHaveProperty('disabled', false);
  });

  it('asks the server once the countdown ends', async () => {
    list = () => json({ success: true, data: { proposals: [card({ expiresInSeconds: 0 })] } });
    open();
    ask();

    await screen.findByText('It expired.');
    expect(screen.queryByRole('button', { name: 'Confirm' })).toBeNull();
  });

  it('brings pending cards back after a reload, even after the question limit', async () => {
    const chatHistory = Array.from({ length: 5 }, (_, i) => ({ role: 'user', content: `q${i}` }));
    open({ chatHistory, conversationId: '4f9d2c1e-8b7a-4c3d-9e2f-1a2b3c4d5e6f' });

    const confirm = await screen.findByRole('button', { name: 'Confirm' });
    expect(confirm).toHaveProperty('disabled', false);
    expect(calls('?conversationId=')[0][0]).toContain('4f9d2c1e-8b7a-4c3d-9e2f-1a2b3c4d5e6f');
  });

  it('looks for proposals even when the reply fails', async () => {
    chat = () => {
      throw new TypeError('offline');
    };
    open();
    ask();

    await screen.findByRole('group', { name: 'Update RSVP' });
  });

  it('keeps a pending change when closed, for when the chat is opened again', async () => {
    open();
    ask();
    await screen.findByRole('button', { name: 'Confirm' });
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(saved()).toMatchObject({ isOpen: false, screen: 'chat', conversationId: expect.any(String) });
    fireEvent.click(screen.getByRole('button', { name: 'NupciBot' }));
    expect(await screen.findByRole('button', { name: 'Confirm' })).toBeTruthy();

    // Also when another page was opened meanwhile.
    const state = { ...saved(), isOpen: false };
    cleanup();
    open(state);
    fireEvent.click(screen.getByRole('button', { name: 'NupciBot' }));
    expect(await screen.findByRole('button', { name: 'Confirm' })).toBeTruthy();
  });

  it('keeps the conversation when closed before the reply is there', async () => {
    let release!: (response: Response) => void;
    chat = () => new Promise<Response>((resolve) => (release = resolve));
    open();
    ask();
    await waitFor(() => expect(calls('/chat')).toHaveLength(1));
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    release(new Response('Waiting for your approval.', { headers: { 'Content-Type': 'text/plain' } }));
    await waitFor(() => expect(calls('?conversationId=')).toHaveLength(1));
    fireEvent.click(screen.getByRole('button', { name: 'NupciBot' }));
    expect(await screen.findByRole('button', { name: 'Confirm' })).toBeTruthy();
  });

  it('forgets the conversation on close once every change was decided', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      open();
      ask();
      fireEvent.click(await screen.findByRole('button', { name: 'Confirm' }));
      // Let the widget finish saving before closing it.
      await waitFor(() => expect(saved().chatHistory).toHaveLength(3));
      fireEvent.click(screen.getByRole('button', { name: 'Close' }));
      await vi.advanceTimersByTimeAsync(400);
      expect(saved()).toBeNull();

      fireEvent.click(screen.getByRole('button', { name: 'NupciBot' }));
      expect(screen.queryByTestId('proposal-card')).toBeNull();
      expect(saved().conversationId).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('NupciBot reply links', () => {
  it('only ever leave the app over http(s), and never pose as internal pages', async () => {
    const content = [
      'See', '', 'References', '- Guide|https://nupci.test/guide', '- Script|javascript:alert(1)', '- Data|data:text/html,x',
      '[LINKS]', '/admin/guests|Guests', '//evil.test|Tables', '/\\evil.test|Seating',
    ].join('\n');
    open({ chatHistory: [{ role: 'assistant', content }] });
    expect(await screen.findByText('Guests')).toBeTruthy();
    expect(screen.queryByText('Tables')).toBeNull();
    expect(screen.queryByText('Seating')).toBeNull();
    expect([...document.querySelectorAll('a')].map((a) => a.getAttribute('href'))).toEqual([
      'https://nupci.test/guide',
      '/admin/guests',
    ]);
    expect(screen.getByText(/Script/)).toBeTruthy();
  });
});
