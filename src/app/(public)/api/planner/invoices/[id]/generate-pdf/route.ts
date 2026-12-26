import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/db/prisma';
import { requireRole } from '@/lib/auth/middleware';
import { INVOICE_PDF_INCLUDE, renderInvoicePdf } from '@/lib/pdf/planner-documents';
import { put, del } from '@vercel/blob';
import { getLanguageFromRequest } from '@/lib/i18n/server';

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireRole('planner');
    if (!user.planner_id) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    const { id } = await params;
    const force = new URL(request.url).searchParams.get('force') === 'true';

    const invoice = await prisma.invoice.findFirst({
      where: { id, planner_id: user.planner_id },
      include: INVOICE_PDF_INCLUDE,
    });
    if (!invoice) return NextResponse.json({ error: 'Not found' }, { status: 404 });

    // Return cached PDF unless a regeneration is needed
    if (invoice.pdf_url && !force) {
      return NextResponse.json({ data: { pdf_url: invoice.pdf_url, invoice } });
    }

    const buffer = await renderInvoicePdf(invoice, await getLanguageFromRequest());

    // Delete the old blob first so we always upload to a fresh URL.
    // Vercel Blob serves URLs with Cache-Control: immutable — reusing the same
    // URL after overwriting means browsers and CDN keep serving the old file.
    if (invoice.pdf_url?.startsWith('http')) {
      try { await del(invoice.pdf_url); } catch { /* non-fatal */ }
    }

    // Unique path per generation guarantees a new URL each time
    const blob = await put(`invoices/${id}/invoice-${Date.now()}.pdf`, buffer, {
      access: 'public',
      contentType: 'application/pdf',
    });

    const updated = await prisma.invoice.update({
      where: { id },
      data: { pdf_url: blob.url },
    });

    return NextResponse.json({ data: { pdf_url: blob.url, invoice: updated } });
  } catch (error) {
    console.error('Invoice PDF generation error:', error);
    return NextResponse.json({ error: 'Failed to generate PDF' }, { status: 500 });
  }
}
