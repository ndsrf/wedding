/** Stub: the web UI branch provides the localized version with these signatures. */

import type { ProposalPreview } from '@/lib/ai/agent/types';
import type { DecisionResult } from './types';

export interface LocalizedPreview {
  title: string;
  subject: string;
  lines: string[];
  warnings: string[];
}

export function localizePreview(preview: ProposalPreview, _language: string): LocalizedPreview {
  return {
    title: preview.kind,
    subject: preview.subject,
    lines: preview.changes.map((c) => (c.from ? `${c.label}: ${c.from} → ${c.to}` : `${c.label}: ${c.to}`)),
    warnings: preview.warnings ?? [],
  };
}

export function localizeDecision(result: DecisionResult, _language: string): string {
  return result.status;
}
