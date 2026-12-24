/** What the web widget and the approval page show for a proposal, in one language. */

import type { AgentProposalStatus } from '@prisma/client';
import { localizeDecision, localizePreview } from '@/lib/ai/proposals/localize';
import type { DecisionResult, ProposalView } from '@/lib/ai/proposals/types';

export interface ProposalCardData {
  id: string;
  status: AgentProposalStatus;
  title: string;
  subject: string;
  lines: string[];
  warnings: string[];
  expiresAt: string;
  /** Relative, so a wrong clock in the browser does not move the deadline. */
  expiresInSeconds: number;
  /** Outcome text, null while pending. */
  message: string | null;
}

function pastDecision(view: ProposalView): DecisionResult | null {
  const proposalId = view.id;
  switch (view.status) {
    case 'PENDING':
      return null;
    case 'EXECUTED':
      return { status: 'executed', proposalId, result: view.result, alreadyDecided: false };
    case 'REJECTED':
      return { status: 'rejected', proposalId, alreadyDecided: false };
    case 'EXPIRED':
      return { status: 'expired', proposalId };
    case 'STALE':
      return { status: 'stale', proposalId, reason: (view.result?.reason as string | undefined) ?? null };
    case 'FAILED':
      return { status: 'failed', proposalId };
  }
}

export function toCardData(view: ProposalView, language: string): ProposalCardData {
  // The preview is erased after 90 days.
  const text = localizePreview(view.preview ?? { kind: view.toolName, subject: '', changes: [] }, language);
  const decision = pastDecision(view);
  return {
    id: view.id,
    status: view.status,
    ...text,
    expiresAt: view.expiresAt,
    expiresInSeconds: Math.max(0, Math.ceil((Date.parse(view.expiresAt) - Date.now()) / 1000)),
    message: decision && localizeDecision(decision, language),
  };
}
