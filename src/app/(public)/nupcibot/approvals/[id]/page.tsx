/**
 * Approval page, the target of the links given to MCP clients. Opening it only
 * reads; a signed-in user commits with the buttons.
 */

import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import { z } from 'zod';
import { getCurrentUser } from '@/lib/auth/middleware';
import { getProposal } from '@/lib/ai/proposals/service';
import { getLanguageFromRequest } from '@/lib/i18n/server';
import { toCardData } from '@/app/(public)/api/nupcibot/proposals/card';
import { webDecider } from '@/app/(public)/api/nupcibot/proposals/decider';
import { ApprovalView } from './ApprovalView';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { robots: { index: false, follow: false } };

export default async function ApprovalPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  // Validated first, so nothing but an id ever reaches the callback URL.
  if (!z.uuid().safeParse(id).success) notFound();

  const user = await getCurrentUser();
  if (!user) redirect(`/auth/signin?callbackUrl=${encodeURIComponent(`/nupcibot/approvals/${id}`)}`);

  const decider = await webDecider(user);
  const proposal = decider && (await getProposal(decider, id));
  if (!proposal) notFound();

  const language = await getLanguageFromRequest();
  return <ApprovalView initial={toCardData(proposal, language)} language={language} />;
}
