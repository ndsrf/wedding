/**
 * Wedding summary: a single PDF with every section of the wedding and its attached files.
 */

import { prisma } from '@/lib/db/prisma';
import { formatDateByLanguage } from '@/lib/date-formatter';
import type { Language } from '@/lib/i18n/config';
import { getTranslations } from '@/lib/i18n/server';
import { SummaryBuilder } from './builder';
import { noticePart, SUMMARY_SECTIONS, SUMMARY_WEDDING_INCLUDE, type SummaryContext, type SummaryPart } from './sections';

/**
 * Time after which no more files are downloaded. The routes allow 300 s, the most every
 * Vercel plan offers, so this leaves ample room to finish the sections and save the PDF.
 */
const DOWNLOAD_BUDGET_MS = 180_000;

export interface WeddingSummaryOptions {
  locale: Language;
  audience: SummaryContext['audience'];
}

export async function exportWeddingSummaryPdf(
  weddingId: string,
  { locale, audience }: WeddingSummaryOptions,
): Promise<{ bytes: Uint8Array; filename: string }> {
  const startedAt = Date.now();
  const [wedding, { t }] = await Promise.all([
    prisma.wedding.findUnique({ where: { id: weddingId }, include: SUMMARY_WEDDING_INCLUDE }),
    getTranslations(locale),
  ]);
  if (!wedding) throw new Error('Wedding not found');

  const ctx: SummaryContext = { wedding, locale, audience, t, deadline: startedAt + DOWNLOAD_BUDGET_MS };
  const builder = await SummaryBuilder.create();

  // One at a time: rendering is CPU-bound, and this way only one section is in memory
  for (const section of SUMMARY_SECTIONS) {
    const sectionStartedAt = Date.now();
    const title = t(`admin.weddingSummary.sections.${section.id}`);
    let parts: SummaryPart[];
    try {
      parts = await section.build(ctx);
    } catch (error) {
      // A single broken section must not cost the couple the whole summary
      console.error(`[wedding-summary] Section "${section.id}" failed:`, error);
      builder.startSection(title, t('admin.weddingSummary.sectionFailed'));
      continue;
    }
    if (parts.length === 0) continue;
    builder.startSection(title);
    for (const part of parts) {
      try {
        await builder.append(part.pdf, part.title);
      } catch (error) {
        console.error(`[wedding-summary] Part "${part.title}" of "${section.id}" failed:`, error);
        const notice = await noticePart(ctx, part.title ?? title, t('admin.weddingSummary.documentFailed'));
        await builder.append(notice.pdf, notice.title);
      }
    }
    console.log(`[wedding-summary] ${section.id}: ${Date.now() - sectionStartedAt} ms`);
  }

  const format = (date: Date) =>
    formatDateByLanguage(date, locale, { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
  const now = new Date();
  const bytes = await builder.finish({
    coupleNames: wedding.couple_names,
    title: t('admin.weddingSummary.title'),
    date: format(wedding.wedding_date),
    place: wedding.main_event_location?.name ?? wedding.location,
    indexTitle: t('admin.weddingSummary.index'),
    generatedOn: t('admin.weddingSummary.generatedOn', { date: format(now) }),
  });
  console.log(
    `[wedding-summary] ${builder.pageCount} pages, ${(bytes.length / 1024 / 1024).toFixed(1)} MB in ${Date.now() - startedAt} ms`,
  );

  return { bytes, filename: `wedding-summary-${now.toISOString().split('T')[0]}.pdf` };
}
