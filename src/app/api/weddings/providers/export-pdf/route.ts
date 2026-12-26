/**
 * API endpoint for exporting wedding providers to PDF
 */

import { NextRequest, NextResponse } from 'next/server';
import { getLocale } from 'next-intl/server';
import { getCurrentUser, hasAnyRole } from '@/lib/auth/middleware';
import { renderWeddingProvidersPdf } from '@/lib/providers/wedding-providers-pdf';

export async function POST(req: NextRequest) {
  try {
    if (!hasAnyRole(await getCurrentUser(), ['planner', 'wedding_admin'])) {
      return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
    }

    const body = await req.json();
    const { weddingProviders, plannedGuests, weddingId } = body;

    // Input validation
    if (!Array.isArray(weddingProviders)) {
      return NextResponse.json(
        { error: 'weddingProviders must be an array' },
        { status: 400 }
      );
    }

    if (typeof plannedGuests !== 'number' || plannedGuests < 0) {
      return NextResponse.json(
        { error: 'plannedGuests must be a non-negative number' },
        { status: 400 }
      );
    }

    if (weddingId && typeof weddingId !== 'string') {
      return NextResponse.json(
        { error: 'weddingId must be a string' },
        { status: 400 }
      );
    }

    const locale = await getLocale() as 'es' | 'en' | 'fr' | 'it' | 'de';
    const buffer = await renderWeddingProvidersPdf({ weddingProviders, plannedGuests, weddingId, locale });

    // Generate unique filename with timestamp
    const now = new Date();
    const dateStr = now.toISOString().split('T')[0];
    const timeStr = now.toISOString().split('T')[1].split('.')[0].replace(/:/g, '');
    const filename = `wedding-providers-${dateStr}-${timeStr}.pdf`;

    return new NextResponse(new Uint8Array(buffer), {
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `attachment; filename="${filename}"`,
      },
    });
  } catch (error) {
    console.error('Error generating PDF:', error);
    return NextResponse.json(
      { error: 'Failed to generate PDF' },
      { status: 500 }
    );
  }
}
