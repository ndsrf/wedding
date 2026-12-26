'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { announceChangeApproved } from '@/hooks/useChangeApproved';
import type { ProposalCardData } from '@/app/(public)/api/nupcibot/proposals/card';

export type CardProposal = ProposalCardData & {
  /** Local time at which the confirm button stops working. */
  deadline: number;
};

export type ProposalOutcome = Pick<ProposalCardData, 'status' | 'message'>;

export function withDeadline(data: ProposalCardData): CardProposal {
  return { ...data, deadline: Date.now() + data.expiresInSeconds * 1000 };
}

const FINAL_STATUS = {
  executed: 'EXECUTED',
  rejected: 'REJECTED',
  expired: 'EXPIRED',
  stale: 'STALE',
  failed: 'FAILED',
} as const;

const STATUS_STYLE: Record<ProposalCardData['status'], string> = {
  PENDING: 'text-gray-500',
  EXECUTED: 'text-emerald-700',
  REJECTED: 'text-gray-600',
  EXPIRED: 'text-amber-700',
  STALE: 'text-amber-700',
  FAILED: 'text-red-600',
};

function formatRemaining(ms: number): string {
  const seconds = Math.ceil(ms / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

interface ProposalCardProps {
  proposal: CardProposal;
  language: string;
  /** The parent owns the status, so it survives the card being unmounted. */
  onDecided: (id: string, outcome: ProposalOutcome) => void;
}

export function ProposalCard({ proposal, language, onDecided }: ProposalCardProps) {
  const t = useTranslations('nupcibotProposals.card');
  const router = useRouter();
  const titleId = useId();
  const detailsId = useId();
  const [busy, setBusy] = useState<'confirm' | 'reject' | null>(null);
  const [error, setError] = useState('');
  const [now, setNow] = useState(() => Date.now());
  // State updates are too late to stop the second click of a double click.
  const inFlight = useRef(false);
  const acted = useRef(false);
  const statusRef = useRef<HTMLParagraphElement>(null);

  const { id, status, deadline } = proposal;
  const pending = status === 'PENDING';
  const remaining = Math.max(0, deadline - now);
  const overdue = pending && remaining === 0;
  const url = `/api/nupcibot/proposals/${id}`;

  useEffect(() => {
    if (!pending) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [pending]);

  // The server decides whether it really expired, or was decided elsewhere.
  useEffect(() => {
    if (!overdue || inFlight.current) return;
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch(`${url}?language=${language}`, { cache: 'no-store' });
        const current: ProposalCardData | undefined = (await res.json()).data?.proposal;
        if (!cancelled && current && current.status !== 'PENDING') {
          onDecided(id, { status: current.status, message: current.message });
        }
      } catch {
        // The buttons stay disabled; a reload asks again.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [overdue, url, language, id, onDecided]);

  // The buttons disappear once decided, so move focus to the outcome.
  useEffect(() => {
    if (!pending && acted.current) statusRef.current?.focus();
  }, [pending]);

  async function send(action: 'confirm' | 'reject') {
    if (inFlight.current) return;
    inFlight.current = true;
    acted.current = true;
    setBusy(action);
    setError('');
    try {
      const res = await fetch(`${url}/${action}?language=${language}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
      const body = await res.json();
      const final = FINAL_STATUS[body.data?.status as keyof typeof FINAL_STATUS];
      if (final) {
        onDecided(id, { status: final, message: body.data.message });
        if (final === 'EXECUTED') {
          router.refresh();
          announceChangeApproved();
        }
      } else if (res.status === 404) {
        onDecided(id, { status: 'FAILED', message: body.error?.message ?? t('requestError') });
      } else {
        setError(res.status === 401 ? t('signInAgain') : t('requestError'));
      }
    } catch {
      // Retrying is safe: a proposal is applied at most once.
      setError(t('requestError'));
    } finally {
      inFlight.current = false;
      setBusy(null);
    }
  }

  return (
    <div
      role="group"
      aria-labelledby={titleId}
      data-testid="proposal-card"
      data-status={status}
      className="w-full rounded-xl border-2 border-rose-200 bg-white p-3 text-left text-sm"
    >
      {pending && <p className="text-xs font-semibold uppercase tracking-wide text-rose-500">{t('needsApproval')}</p>}
      <div id={detailsId}>
        <p id={titleId} className="font-bold text-gray-800">{proposal.title}</p>
        <p className="text-gray-600 break-words">{proposal.subject}</p>
      </div>
      {proposal.lines.length > 0 && (
        <ul className="mt-2 space-y-0.5 rounded-lg bg-gray-50 px-2.5 py-2 text-xs text-gray-700">
          {proposal.lines.map((line, i) => (
            <li key={i} className="break-words">{line}</li>
          ))}
        </ul>
      )}
      {proposal.warnings.length > 0 && (
        <ul aria-label={t('warnings')} className="mt-2 space-y-0.5 rounded-lg bg-amber-50 px-2.5 py-2 text-xs text-amber-800">
          {proposal.warnings.map((warning, i) => (
            <li key={i} className="break-words">⚠ {warning}</li>
          ))}
        </ul>
      )}
      {pending && (
        <>
          <p className="mt-2 text-xs text-gray-400">
            <time dateTime={proposal.expiresAt}>{t('expiresIn', { time: formatRemaining(remaining) })}</time>
          </p>
          <div className="mt-2 flex gap-2">
            <button
              type="button"
              onClick={() => send('confirm')}
              disabled={busy !== null || overdue}
              aria-describedby={detailsId}
              className="flex-1 rounded-xl bg-gradient-to-r from-rose-500 to-pink-600 py-2 text-sm font-semibold text-white transition-all hover:from-rose-600 hover:to-pink-700 focus:outline-none focus:ring-2 focus:ring-rose-300 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {busy === 'confirm' ? t('confirming') : t('confirm')}
            </button>
            <button
              type="button"
              onClick={() => send('reject')}
              disabled={busy !== null || overdue}
              aria-describedby={detailsId}
              className="flex-1 rounded-xl border border-gray-200 py-2 text-sm font-medium text-gray-600 transition-colors hover:bg-gray-50 focus:outline-none focus:ring-2 focus:ring-rose-300 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {busy === 'reject' ? t('cancelling') : t('cancel')}
            </button>
          </div>
        </>
      )}
      <p
        ref={statusRef}
        role="status"
        aria-live="polite"
        tabIndex={-1}
        className={`text-xs font-medium focus:outline-none ${error ? 'text-red-600' : STATUS_STYLE[status]} ${error || proposal.message ? 'mt-2' : ''}`}
      >
        {error || proposal.message}
      </p>
    </div>
  );
}
