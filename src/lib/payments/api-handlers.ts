/**
 * Shared Payment API Handlers
 *
 * Contains the full business logic for every payment API operation.
 * Route files (admin and planner) are thin auth-and-dispatch wrappers
 * that call these handlers after resolving the wedding ID and verifying
 * role-specific access.
 *
 * See CONSOLIDATION_PLAN.md for the full consolidation strategy.
 */

import { NextResponse } from 'next/server';
import { z } from 'zod';
import { prisma } from '@/lib/db/prisma';
import type {
  APIResponse,
  ListPaymentsResponse,
  RecordPaymentResponse,
  UpdatePaymentResponse,
} from '@/types/api';
import { API_ERROR_CODES } from '@/types/api';
import type { PaymentMethod, Prisma } from '@prisma/client';
import { invalidateStatsForWedding } from '@/lib/guests/api-handlers';
import { buildGiftSummary } from './summary';
import { GIFT_METHODS, DEFAULT_GIFT_METHOD, PHYSICAL_GIFT, type GiftMethod } from './methods';

// ============================================================================
// SHARED ERROR HANDLER
// ============================================================================

export function handlePaymentApiError(
  error: unknown,
  context: { operation: string },
): NextResponse {
  const msg = error instanceof Error ? error.message : '';

  if (msg.includes('UNAUTHORIZED')) {
    const body: APIResponse = {
      success: false,
      error: { code: API_ERROR_CODES.UNAUTHORIZED, message: 'Authentication required' },
    };
    return NextResponse.json(body, { status: 401 });
  }

  if (msg.includes('FORBIDDEN')) {
    const body: APIResponse = {
      success: false,
      error: { code: API_ERROR_CODES.FORBIDDEN, message: 'Access denied' },
    };
    return NextResponse.json(body, { status: 403 });
  }

  if (error instanceof z.ZodError) {
    const body: APIResponse = {
      success: false,
      error: {
        code: API_ERROR_CODES.VALIDATION_ERROR,
        message: 'Invalid request data',
        details: error.issues,
      },
    };
    return NextResponse.json(body, { status: 400 });
  }

  console.error(`Error in ${context.operation}:`, error);
  const body: APIResponse = {
    success: false,
    error: { code: API_ERROR_CODES.INTERNAL_ERROR, message: `Failed to ${context.operation}` },
  };
  return NextResponse.json(body, { status: 500 });
}

// ============================================================================
// SHARED HELPERS
// ============================================================================

/** Returns a 400 response if the date is in the future or over a year old */
function rejectInvalidDate(transactionDate: Date): NextResponse | null {
  const oneYearAgo = new Date();
  oneYearAgo.setFullYear(oneYearAgo.getFullYear() - 1);

  let error: { code: string; message: string } | null = null;
  if (transactionDate > new Date()) {
    error = {
      code: API_ERROR_CODES.TRANSACTION_DATE_FUTURE,
      message: 'Transaction date cannot be in the future',
    };
  } else if (transactionDate < oneYearAgo) {
    error = {
      code: API_ERROR_CODES.TRANSACTION_DATE_TOO_OLD,
      message: 'Transaction date cannot be more than 1 year in the past',
    };
  }

  return error ? NextResponse.json({ success: false, error } satisfies APIResponse, { status: 400 }) : null;
}

const positiveAmountSchema = z.object({ amount: z.number().positive('Amount must be positive') });

/** Physical gifts are not valued, so they are stored as 0; any other gift needs a positive amount */
function resolveGiftAmount(method: PaymentMethod, amount: number | undefined): number {
  return method === PHYSICAL_GIFT ? 0 : positiveAmountSchema.parse({ amount }).amount;
}

/**
 * Server-side counterpart of the read-only mode a disabled wedding has in the
 * admin UI. Planners keep write access, so only the admin routes call this.
 */
export async function rejectIfWeddingDisabled(weddingId: string): Promise<NextResponse | null> {
  const wedding = await prisma.wedding.findUnique({
    where: { id: weddingId },
    select: { is_disabled: true },
  });
  if (!wedding?.is_disabled) return null;

  const body: APIResponse = {
    success: false,
    error: { code: API_ERROR_CODES.FORBIDDEN, message: 'This wedding is read-only' },
  };
  return NextResponse.json(body, { status: 403 });
}

// ============================================================================
// LIST PAYMENTS
// ============================================================================

const listPaymentsQuerySchema = z.object({
  page: z.coerce.number().int().positive().default(1),
  limit: z.coerce.number().int().positive().max(100).default(50),
  status: z.enum(['PENDING', 'RECEIVED', 'CONFIRMED']).optional(),
  family_id: z.string().uuid().optional(),
});

export async function listPaymentsHandler(
  weddingId: string,
  searchParams: URLSearchParams,
): Promise<NextResponse> {
  const queryParams = listPaymentsQuerySchema.parse({
    page: searchParams.get('page') || 1,
    limit: searchParams.get('limit') || 50,
    status: searchParams.get('status') || undefined,
    family_id: searchParams.get('family_id') || undefined,
  });

  const { page, limit, status, family_id } = queryParams;
  const skip = (page - 1) * limit;

  const whereClause: Prisma.GiftWhereInput = { wedding_id: weddingId };
  if (status) whereClause.status = status;
  if (family_id) whereClause.family_id = family_id;

  // Run count, per-status counts, page fetch and summary data in parallel.
  // The groupBy query covers ALL matching rows (no pagination) so the
  // stats cards reflect the full dataset, not just the current page.
  const [total, statusCounts, payments, families, allGifts] = await Promise.all([
    prisma.gift.count({ where: whereClause }),
    prisma.gift.groupBy({
      by: ['status'],
      where: whereClause,
      _count: { _all: true },
    }),
    prisma.gift.findMany({
      where: whereClause,
      skip,
      take: limit,
      orderBy: { transaction_date: 'desc' },
      include: {
        family: {
          select: { id: true, name: true, email: true },
        },
      },
    }),
    prisma.family.findMany({
      where: { wedding_id: weddingId },
      select: { id: true, members: { select: { attending: true } } },
    }),
    prisma.gift.findMany({
      where: { wedding_id: weddingId },
      select: { family_id: true, amount: true, payment_method: true, status: true },
    }),
  ]);

  const countByStatus = (s: 'PENDING' | 'RECEIVED' | 'CONFIRMED') =>
    statusCounts.find((r) => r.status === s)?._count._all ?? 0;

  const stats = {
    total,
    pending: countByStatus('PENDING'),
    received: countByStatus('RECEIVED'),
    confirmed: countByStatus('CONFIRMED'),
  };

  const items = payments.map((p) => ({
    ...p,
    amount: Number(p.amount),
  }));

  const response: ListPaymentsResponse = {
    success: true,
    data: {
      items,
      pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
      stats,
      summary: buildGiftSummary(
        families,
        allGifts.map((g) => ({
          family_id: g.family_id,
          amount: Number(g.amount),
          status: g.status,
          // OTHER is part of the shared enum but is never accepted for gifts
          payment_method: g.payment_method as GiftMethod,
        })),
      ),
    },
  };

  return NextResponse.json(response, { status: 200 });
}

// ============================================================================
// RECORD PAYMENT
// ============================================================================

const recordPaymentSchema = z.object({
  family_id: z.string().uuid(),
  amount: z.number().nonnegative().optional(), // see resolveGiftAmount
  transaction_date: z.string().datetime(),
  payment_method: z.enum(GIFT_METHODS).default(DEFAULT_GIFT_METHOD),
  reference_code_used: z.string().nullish(),
});

export async function recordPaymentHandler(
  weddingId: string,
  body: unknown,
  actorId: string,
): Promise<NextResponse> {
  const validatedData = recordPaymentSchema.parse(body);
  const amount = resolveGiftAmount(validatedData.payment_method, validatedData.amount);

  const family = await prisma.family.findFirst({
    where: { id: validatedData.family_id, wedding_id: weddingId },
  });

  if (!family) {
    const response: APIResponse = {
      success: false,
      error: { code: API_ERROR_CODES.NOT_FOUND, message: 'Family not found in this wedding' },
    };
    return NextResponse.json(response, { status: 404 });
  }

  const transactionDate = new Date(validatedData.transaction_date);
  const invalidDate = rejectInvalidDate(transactionDate);
  if (invalidDate) return invalidDate;

  const payment = await prisma.gift.create({
    data: {
      family_id: validatedData.family_id,
      wedding_id: weddingId,
      amount,
      payment_method: validatedData.payment_method,
      reference_code_used: validatedData.reference_code_used,
      auto_matched: false,
      status: 'PENDING',
      transaction_date: transactionDate,
    },
  });

  await prisma.trackingEvent.create({
    data: {
      family_id: validatedData.family_id,
      wedding_id: weddingId,
      event_type: 'PAYMENT_RECEIVED',
      metadata: {
        admin_id: actorId,
        amount,
        manual_entry: true,
      },
      admin_triggered: true,
    },
  });

  await invalidateStatsForWedding(weddingId);

  const response: RecordPaymentResponse = {
    success: true,
    data: { ...payment, amount: Number(payment.amount) },
  };

  return NextResponse.json(response, { status: 201 });
}

// ============================================================================
// UPDATE PAYMENT
// ============================================================================

const updatePaymentSchema = z.object({
  status: z.enum(['PENDING', 'RECEIVED', 'CONFIRMED']).optional(),
  family_id: z.string().uuid().optional(),
  amount: z.number().nonnegative().optional(), // see resolveGiftAmount
  transaction_date: z.string().datetime().optional(),
  payment_method: z.enum(GIFT_METHODS).optional(),
  reference_code_used: z.string().nullable().optional(),
});

export async function updatePaymentHandler(
  weddingId: string,
  paymentId: string,
  body: unknown,
  actorId: string,
): Promise<NextResponse> {
  const existingPayment = await prisma.gift.findFirst({
    where: { id: paymentId, wedding_id: weddingId },
  });

  if (!existingPayment) {
    const response: APIResponse = {
      success: false,
      error: { code: API_ERROR_CODES.NOT_FOUND, message: 'Payment not found' },
    };
    return NextResponse.json(response, { status: 404 });
  }

  const validatedData = updatePaymentSchema.parse(body);

  const updateData: Prisma.GiftUncheckedUpdateInput = {};

  if (validatedData.family_id && validatedData.family_id !== existingPayment.family_id) {
    const family = await prisma.family.findFirst({
      where: { id: validatedData.family_id, wedding_id: weddingId },
    });
    if (!family) {
      const response: APIResponse = {
        success: false,
        error: { code: API_ERROR_CODES.NOT_FOUND, message: 'Family not found in this wedding' },
      };
      return NextResponse.json(response, { status: 404 });
    }
    updateData.family_id = validatedData.family_id;
    updateData.auto_matched = false;
  }
  if (validatedData.reference_code_used !== undefined) {
    updateData.reference_code_used = validatedData.reference_code_used;
  }

  // A moved gift must not keep the previous family's own reference code. Any
  // other reference (a bank one, say) belongs to the transfer and stays.
  if (updateData.family_id) {
    const reference =
      validatedData.reference_code_used !== undefined
        ? validatedData.reference_code_used
        : existingPayment.reference_code_used;
    const previous = await prisma.family.findFirst({
      where: { id: existingPayment.family_id, wedding_id: weddingId },
      select: { reference_code: true },
    });
    if (reference && reference === previous?.reference_code) {
      updateData.reference_code_used = null;
    }
  }

  if (validatedData.status) updateData.status = validatedData.status;
  if (validatedData.payment_method) updateData.payment_method = validatedData.payment_method;
  if (validatedData.amount !== undefined || validatedData.payment_method) {
    updateData.amount = resolveGiftAmount(
      validatedData.payment_method ?? existingPayment.payment_method,
      validatedData.amount ?? Number(existingPayment.amount),
    );
  }
  if (validatedData.transaction_date) {
    const transactionDate = new Date(validatedData.transaction_date);
    const invalidDate = rejectInvalidDate(transactionDate);
    if (invalidDate) return invalidDate;
    updateData.transaction_date = transactionDate;
  }

  const payment = await prisma.gift.update({
    where: { id: paymentId },
    data: updateData,
  });

  if (
    validatedData.status &&
    validatedData.status !== existingPayment.status &&
    (validatedData.status === 'RECEIVED' || validatedData.status === 'CONFIRMED')
  ) {
    await prisma.trackingEvent.create({
      data: {
        family_id: payment.family_id,
        wedding_id: weddingId,
        event_type: 'PAYMENT_RECEIVED',
        metadata: {
          admin_id: actorId,
          amount: Number(payment.amount),
          status_change: `${existingPayment.status} -> ${validatedData.status}`,
          new_status: validatedData.status,
          payment_id: payment.id,
        },
        admin_triggered: true,
      },
    });
  }

  const snapshot = (gift: typeof existingPayment) => ({
    family_id: gift.family_id,
    amount: Number(gift.amount),
    payment_method: gift.payment_method,
    transaction_date: gift.transaction_date.toISOString(),
    reference_code_used: gift.reference_code_used,
  });
  const before = snapshot(existingPayment);
  const after = snapshot(payment);

  // Status changes have their own event above
  if (JSON.stringify(before) !== JSON.stringify(after)) {
    await prisma.trackingEvent.create({
      data: {
        family_id: payment.family_id,
        wedding_id: weddingId,
        event_type: 'GIFT_UPDATED',
        metadata: { admin_id: actorId, payment_id: payment.id, amount: after.amount, before, after },
        admin_triggered: true,
      },
    });
  }

  await invalidateStatsForWedding(weddingId);

  const response: UpdatePaymentResponse = {
    success: true,
    data: { ...payment, amount: Number(payment.amount) },
  };

  return NextResponse.json(response, { status: 200 });
}

// ============================================================================
// DELETE PAYMENT
// ============================================================================

export async function deletePaymentHandler(
  weddingId: string,
  paymentId: string,
  actorId: string,
): Promise<NextResponse> {
  const notFound = () => {
    const body: APIResponse = {
      success: false,
      error: { code: API_ERROR_CODES.NOT_FOUND, message: 'Payment not found' },
    };
    return NextResponse.json(body, { status: 404 });
  };

  const gift = await prisma.gift.findFirst({ where: { id: paymentId, wedding_id: weddingId } });
  if (!gift) return notFound();

  // deleteMany so that a concurrent delete is a 404 rather than an exception
  const { count } = await prisma.gift.deleteMany({
    where: { id: paymentId, wedding_id: weddingId },
  });
  if (count === 0) return notFound();

  await prisma.trackingEvent.create({
    data: {
      family_id: gift.family_id,
      wedding_id: weddingId,
      event_type: 'GIFT_DELETED',
      metadata: {
        admin_id: actorId,
        payment_id: gift.id,
        amount: Number(gift.amount),
        payment_method: gift.payment_method,
        status: gift.status,
        transaction_date: gift.transaction_date.toISOString(),
        reference_code_used: gift.reference_code_used,
      },
      admin_triggered: true,
    },
  });

  await invalidateStatsForWedding(weddingId);

  return NextResponse.json({ success: true } satisfies APIResponse, { status: 200 });
}
