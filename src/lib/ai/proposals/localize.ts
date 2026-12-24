/**
 * Turns the language-neutral parts of a proposal into text. Server-safe and
 * free of React, so web, WhatsApp and MCP routes can all use it.
 */

import de from '@/messages/de/common.json';
import en from '@/messages/en/common.json';
import es from '@/messages/es/common.json';
import fr from '@/messages/fr/common.json';
import it from '@/messages/it/common.json';
import type { PreviewValue, PreviewWarning, ProposalPreview } from '@/lib/ai/agent/types';
import type { DecisionResult } from './types';

const MESSAGES = {
  en: en.nupcibotProposals,
  es: es.nupcibotProposals,
  fr: fr.nupcibotProposals,
  it: it.nupcibotProposals,
  de: de.nupcibotProposals,
};

/** Accepts "ES", "es" or "es-ES"; anything unsupported reads as English. */
function resolve(language: string) {
  const code = language.slice(0, 2).toLowerCase();
  const locale = Object.hasOwn(MESSAGES, code) ? (code as keyof typeof MESSAGES) : 'en';
  return { locale, t: MESSAGES[locale] };
}

/** Own keys only: stored values such as "constructor" must not reach the prototype. */
function lookup(table: Record<string, string>, key: string): string | undefined {
  return Object.hasOwn(table, key) ? table[key] : undefined;
}

function fill(template: string, values: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (match, key: string) => String(values[key] ?? match));
}

function formatMoney(amount: string, currency: string, locale: string): string {
  try {
    return new Intl.NumberFormat(locale, { style: 'currency', currency }).format(Number(amount));
  } catch {
    // Invoice currencies are free text, and Intl rejects anything but ISO codes.
    return `${amount} ${currency}`;
  }
}

function formatDate(value: string, locale: string): string {
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isNaN(date.getTime())
    ? value
    : new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' }).format(date);
}

function formatValue(value: PreviewValue, language: string): string {
  const { locale, t } = resolve(language);
  if (typeof value === 'string') return value;
  switch (value.type) {
    case 'attendance':
      return t.attendance[value.value];
    case 'table':
      return fill(t.table, { number: value.number });
    case 'money':
      return formatMoney(value.amount, value.currency, locale);
    case 'date':
      return formatDate(value.value, locale);
    case 'payment_method':
      return lookup(t.methods, value.value) ?? value.value;
  }
}

function formatWarning(warning: PreviewWarning | string, language: string): string {
  const { locale, t } = resolve(language);
  if (typeof warning === 'string') return warning;
  if (warning.code === 'overpayment') {
    return fill(t.warnings.overpayment, { amount: formatMoney(warning.amount, warning.currency, locale) });
  }
  return fill(t.warnings[warning.code], { names: warning.names.join(', ') });
}

export function localizePreview(
  preview: ProposalPreview,
  language: string,
): { title: string; subject: string; lines: string[]; warnings: string[] } {
  const { t } = resolve(language);
  return {
    title: lookup(t.titles, preview.kind) ?? t.titles.generic,
    subject: preview.subject,
    lines: preview.changes.map((change) => {
      const label = (change.labelKey && lookup(t.fields, change.labelKey)) || change.label;
      const to = formatValue(change.to, language);
      return change.from === undefined || change.from === null
        ? `${label}: ${to}`
        : `${label}: ${formatValue(change.from, language)} → ${to}`;
    }),
    warnings: (preview.warnings ?? []).map((warning) => formatWarning(warning, language)),
  };
}

export function localizeDecision(result: DecisionResult, language: string): string {
  const { t } = resolve(language);
  const { decisions } = t;
  switch (result.status) {
    case 'executed':
      return result.alreadyDecided ? decisions.alreadyApplied : decisions.applied;
    case 'rejected':
      return result.alreadyDecided ? decisions.alreadyRejected : decisions.rejected;
    case 'stale':
      return lookup(t.stale, result.reason ?? '') ?? decisions.stale;
    case 'invalid_code':
      return fill(decisions.invalidCode, { attempts: result.attemptsLeft });
    case 'expired':
    case 'failed':
    case 'locked':
      return decisions[result.status];
    case 'not_found':
      return decisions.notFound;
  }
}
