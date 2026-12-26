'use client';

import { useCallback, useState } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { ProposalCard, withDeadline, type ProposalOutcome } from '@/components/shared/ProposalCard';
import type { ProposalCardData } from '@/app/(public)/api/nupcibot/proposals/card';

export function ApprovalView({ initial, language }: { initial: ProposalCardData; language: string }) {
  const t = useTranslations('nupcibotProposals.card');
  const [proposal, setProposal] = useState(() => withDeadline(initial));
  const onDecided = useCallback(
    (_id: string, outcome: ProposalOutcome) => setProposal((current) => ({ ...current, ...outcome })),
    [],
  );

  return (
    <main className="min-h-screen bg-gradient-to-br from-rose-50 via-white to-pink-50 flex items-center justify-center p-4">
      <div className="w-full max-w-sm">
        <h1 className="mb-4 text-center text-xl font-bold text-gray-900">{t('pageTitle')}</h1>
        <ProposalCard proposal={proposal} language={language} onDecided={onDecided} />
        <p className="mt-4 text-center">
          <Link href="/" className="text-sm font-medium text-rose-600 hover:text-rose-700">{t('backHome')}</Link>
        </p>
      </div>
    </main>
  );
}
