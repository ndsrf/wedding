/**
 * Server-side rendering of the planner's own documents (quotes, contracts, invoices).
 *
 * Shared by the generate-pdf routes, which cache the result in blob storage, and by the
 * wedding summary, which needs the bytes when no cached PDF exists.
 */

import React from 'react';
import { renderToBuffer } from '@react-pdf/renderer';
import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db/prisma';
import { ContractPDF } from '@/lib/pdf/contract-pdf';
import { InvoicePDF } from '@/lib/pdf/invoice-pdf';
import { QuotePDF } from '@/lib/pdf/quote-pdf';
import { resolveLogoDataUri } from '@/lib/pdf/resolve-logo';
import { getTranslations } from '@/lib/i18n/server';
import { isValidLanguage } from '@/lib/i18n/config';

export const INVOICE_PDF_INCLUDE = {
  line_items: true,
  payments: { orderBy: { payment_date: 'desc' } },
  customer: true,
} satisfies Prisma.InvoiceInclude;

export const QUOTE_PDF_INCLUDE = { line_items: true, customer: true } satisfies Prisma.QuoteInclude;

export const CONTRACT_PDF_INCLUDE = {
  template: { select: { language: true } },
} satisfies Prisma.ContractInclude;

type InvoiceForPdf = Prisma.InvoiceGetPayload<{ include: typeof INVOICE_PDF_INCLUDE }>;
type QuoteForPdf = Prisma.QuoteGetPayload<{ include: typeof QUOTE_PDF_INCLUDE }>;
export type ContractForPdf = Prisma.ContractGetPayload<{ include: typeof CONTRACT_PDF_INCLUDE }>;

export async function renderInvoicePdf(invoice: InvoiceForPdf, locale: string): Promise<Buffer> {
  const [planner, prevInvoice] = await Promise.all([
    prisma.weddingPlanner.findUnique({
      where: { id: invoice.planner_id },
      select: {
        name: true,
        email: true,
        company_email: true,
        legal_name: true,
        vat_number: true,
        address: true,
        phone: true,
        website: true,
        logo_url: true,
        last_external_hash: true,
      },
    }),
    // Fetch the preceding invoice in the same series (highest numero strictly
    // less than the current one) to show its chain hash in the footer.
    // Using lt rather than numero-1 handles gaps and non-1 start numbers.
    invoice.serie && invoice.numero != null
      ? prisma.invoice.findFirst({
          where: {
            planner_id: invoice.planner_id,
            serie: invoice.serie,
            numero: { lt: invoice.numero },
          },
          orderBy: { numero: 'desc' },
          select: { chain_hash: true },
        })
      : Promise.resolve(null),
  ]);

  // If no preceding invoice exists in the series, fall back to the planner's
  // configured external hash (Verifactu continuity from a previous system).
  const previousHash = prevInvoice?.chain_hash ?? planner?.last_external_hash ?? null;

  const { t } = await getTranslations(locale);
  const isProforma = invoice.type === 'PROFORMA';
  const labels = {
    docTitle: isProforma
      ? t('planner.quotesFinances.invoicePdf.proformaDocTitle')
      : t('planner.quotesFinances.invoicePdf.docTitle'),
    invoiceNumber: isProforma
      ? t('planner.quotesFinances.invoicePdf.proformaNumber')
      : t('planner.quotesFinances.invoicePdf.invoiceNumber'),
    issueDate: t('planner.quotesFinances.invoicePdf.issueDate'),
    dueDate: t('planner.quotesFinances.invoicePdf.dueDate'),
    billTo: t('planner.quotesFinances.invoicePdf.billTo'),
    from: t('planner.quotesFinances.invoicePdf.from'),
    services: t('planner.quotesFinances.invoicePdf.services'),
    description: t('planner.quotesFinances.invoicePdf.description'),
    qty: t('planner.quotesFinances.invoicePdf.qty'),
    unitPrice: t('planner.quotesFinances.invoicePdf.unitPrice'),
    total: t('planner.quotesFinances.invoicePdf.total'),
    subtotal: t('planner.quotesFinances.invoicePdf.subtotal'),
    discount: t('planner.quotesFinances.invoicePdf.discount'),
    tax: t('planner.quotesFinances.invoicePdf.tax'),
    amountPaid: t('planner.quotesFinances.invoicePdf.amountPaid'),
    balanceDue: t('planner.quotesFinances.invoicePdf.balanceDue'),
    paymentsReceived: t('planner.quotesFinances.invoicePdf.paymentsReceived'),
    date: t('planner.quotesFinances.invoicePdf.date'),
    method: t('planner.quotesFinances.invoicePdf.method'),
    reference: t('planner.quotesFinances.invoicePdf.reference'),
    amount: t('planner.quotesFinances.invoicePdf.amount'),
    notes: t('planner.quotesFinances.invoicePdf.notes'),
    footer: t('planner.quotesFinances.invoicePdf.footer'),
    idPrefix: t('planner.quotesFinances.invoicePdf.idPrefix'),
    vat: t('planner.quotesFinances.invoicePdf.vat'),
    previousHash: t('planner.quotesFinances.invoicePdf.previousHash'),
  };

  const logoDataUri = await resolveLogoDataUri(planner?.logo_url);

  return renderToBuffer(
    React.createElement(InvoicePDF, {
      invoice,
      company: {
        name: planner?.name ?? 'Wedding Planner',
        email: planner?.company_email || planner?.email,
        logoUrl: logoDataUri,
        legalName: planner?.legal_name ?? undefined,
        vatNumber: planner?.vat_number ?? undefined,
        address: planner?.address ?? undefined,
        phone: planner?.phone ?? undefined,
        website: planner?.website ?? undefined,
      },
      labels,
      locale,
      previousHash,
    }) as never
  );
}

export async function renderQuotePdf(quote: QuoteForPdf, locale: string): Promise<Buffer> {
  const planner = await prisma.weddingPlanner.findUnique({
    where: { id: quote.planner_id },
    select: {
      name: true,
      email: true,
      company_email: true,
      legal_name: true,
      vat_number: true,
      address: true,
      phone: true,
      website: true,
      logo_url: true,
    },
  });

  const { t } = await getTranslations(locale);
  const labels = {
    docTitle: t('planner.quotesFinances.quotePdf.docTitle'),
    quoteReference: t('planner.quotesFinances.quotePdf.quoteReference'),
    issueDate: t('planner.quotesFinances.quotePdf.issueDate'),
    validUntil: t('planner.quotesFinances.quotePdf.validUntil'),
    quoteFor: t('planner.quotesFinances.quotePdf.quoteFor'),
    from: t('planner.quotesFinances.quotePdf.from'),
    services: t('planner.quotesFinances.quotePdf.services'),
    description: t('planner.quotesFinances.quotePdf.description'),
    qty: t('planner.quotesFinances.quotePdf.qty'),
    unitPrice: t('planner.quotesFinances.quotePdf.unitPrice'),
    total: t('planner.quotesFinances.quotePdf.total'),
    subtotal: t('planner.quotesFinances.quotePdf.subtotal'),
    discount: t('planner.quotesFinances.quotePdf.discount'),
    tax: t('planner.quotesFinances.quotePdf.tax'),
    notes: t('planner.quotesFinances.quotePdf.notes'),
    footer: t('planner.quotesFinances.quotePdf.footer'),
    event: t('planner.quotesFinances.quotePdf.event'),
    vat: t('planner.quotesFinances.quotePdf.vat'),
    version: t('planner.quotesFinances.quotePdf.version'),
  };

  const logoDataUri = await resolveLogoDataUri(planner?.logo_url);

  return renderToBuffer(
    React.createElement(QuotePDF, {
      quote,
      company: {
        name: planner?.name ?? 'Wedding Planner',
        email: planner?.company_email || planner?.email,
        logoUrl: logoDataUri,
        legalName: planner?.legal_name ?? undefined,
        vatNumber: planner?.vat_number ?? undefined,
        address: planner?.address ?? undefined,
        phone: planner?.phone ?? undefined,
        website: planner?.website ?? undefined,
      },
      labels,
      locale,
    }) as never
  );
}

export async function renderContractPdf(contract: ContractForPdf, fallbackLocale: string): Promise<Buffer> {
  const planner = await prisma.weddingPlanner.findUnique({
    where: { id: contract.planner_id },
    select: {
      name: true,
      email: true,
      legal_name: true,
      vat_number: true,
      address: true,
      phone: true,
      website: true,
      logo_url: true,
      signature_url: true,
    },
  });

  // Use the template's language; fall back to the requested one
  const templateLangRaw = contract.template?.language?.toLowerCase();
  const locale = (templateLangRaw && isValidLanguage(templateLangRaw))
    ? templateLangRaw
    : fallbackLocale;
  const { t } = await getTranslations(locale);
  const labels = {
    dateLabel: t('planner.quotesFinances.contractPdf.dateLabel'),
    footer: t('planner.quotesFinances.contractPdf.footer'),
    sigPageTitle: t('planner.quotesFinances.contractPdf.sigPageTitle'),
    sigPageSubtitle: t('planner.quotesFinances.contractPdf.sigPageSubtitle'),
    weddingPlanner: t('planner.quotesFinances.contractPdf.weddingPlanner'),
    clientSigner: t('planner.quotesFinances.contractPdf.clientSigner'),
    signatureDate: t('planner.quotesFinances.contractPdf.signatureDate'),
  };

  const [logoDataUri, signatureDataUri] = await Promise.all([
    resolveLogoDataUri(planner?.logo_url),
    resolveLogoDataUri(planner?.signature_url),
  ]);

  return renderToBuffer(
    React.createElement(ContractPDF, {
      title: contract.title,
      content: contract.content as { type: string; content?: never[] },
      company: {
        name: planner?.name ?? 'Wedding Planner',
        email: planner?.email,
        logoUrl: logoDataUri,
        legalName: planner?.legal_name ?? undefined,
        vatNumber: planner?.vat_number ?? undefined,
        address: planner?.address ?? undefined,
        phone: planner?.phone ?? undefined,
        website: planner?.website ?? undefined,
        signatureUrl: signatureDataUri,
      },
      signerName: contract.signer_name ?? contract.signer_email ?? undefined,
      createdAt: contract.created_at,
      labels,
      locale,
    }) as never
  );
}
