/**
 * @vitest-environment jsdom
 */
import { createElement } from 'react';
import { render, cleanup } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const route = { pathname: '/planner/weddings/a', params: { id: 'a' } as Record<string, string> };
const mounted: string[] = [];

vi.mock('next/navigation', () => ({
  usePathname: () => route.pathname,
  useParams: () => route.params,
}));
vi.mock('next-auth/react', () => ({ useSession: () => ({ data: { user: { role: 'planner' } } }) }));
vi.mock('@/components/shared/NupciBot', async () => {
  const { useState } = await import('react');
  return {
    NupciBot: ({ storageKey }: { storageKey: string }) => {
      // Runs once per mounted instance.
      useState(() => mounted.push(storageKey));
      return null;
    },
  };
});

const { UniversalNupciBot } = await import('@/components/shared/UniversalNupciBot');

afterEach(cleanup);

describe('the planner chat', () => {
  it('starts over, with its own storage, when the planner moves to another wedding', () => {
    const view = render(createElement(UniversalNupciBot));
    route.pathname = '/planner/weddings/b';
    route.params = { id: 'b' };
    view.rerender(createElement(UniversalNupciBot));
    expect(mounted).toEqual(['nupcibot_planner_state_a', 'nupcibot_planner_state_b']);
  });
});
