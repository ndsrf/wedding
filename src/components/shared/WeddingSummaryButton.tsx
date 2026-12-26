'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { FileDown, Loader2 } from 'lucide-react';
import { downloadBlob } from '@/lib/download-blob';

interface WeddingSummaryButtonProps {
  /** Admin or planner wedding-summary endpoint */
  endpoint: string;
}

/** Generates and downloads the PDF with the whole wedding. */
export function WeddingSummaryButton({ endpoint }: WeddingSummaryButtonProps) {
  const t = useTranslations('admin.weddingSummary');
  const [status, setStatus] = useState<'idle' | 'generating' | 'error'>('idle');
  const generating = status === 'generating';

  const handleClick = async () => {
    setStatus('generating');
    try {
      const response = await fetch(endpoint);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      await downloadBlob(response, 'wedding-summary.pdf');
      setStatus('idle');
    } catch (error) {
      console.error('Error downloading wedding summary:', error);
      setStatus('error');
    }
  };

  return (
    <div className="flex-shrink-0 flex flex-col items-center max-w-[11rem] sm:max-w-[15rem]">
      <button
        type="button"
        onClick={handleClick}
        disabled={generating}
        className="inline-flex items-center justify-center gap-2 bg-gradient-to-br from-rose-500 to-pink-600 text-white rounded-xl px-4 py-3 sm:px-6 sm:py-4 text-sm sm:text-base font-semibold shadow-lg shadow-rose-200 hover:from-rose-600 hover:to-pink-700 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-rose-500 disabled:opacity-70 disabled:cursor-wait transition-colors"
      >
        {generating ? (
          <Loader2 className="h-5 w-5 flex-shrink-0 animate-spin" aria-hidden="true" />
        ) : (
          <FileDown className="h-5 w-5 flex-shrink-0" aria-hidden="true" />
        )}
        {generating ? t('generating') : t('download')}
      </button>
      <p role="status" className={`text-xs text-center ${status === 'error' ? 'text-red-600' : 'text-gray-500'}`}>
        {status !== 'idle' && <span className="block mt-2">{generating ? t('generatingHint') : t('error')}</span>}
      </p>
    </div>
  );
}
