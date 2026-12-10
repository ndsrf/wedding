/**
 * @jest-environment node
 */
import { prisma } from '@/lib/db/prisma';
import { updatePaymentHandler, deletePaymentHandler } from '@/lib/payments/api-handlers';
import { invalidateStatsForWedding } from '@/lib/guests/api-handlers';

jest.mock('@/lib/db/prisma', () => ({
  prisma: {
    gift: { findFirst: jest.fn(), update: jest.fn(), deleteMany: jest.fn() },
    family: { findFirst: jest.fn() },
    trackingEvent: { create: jest.fn() },
  },
}));
jest.mock('@/lib/guests/api-handlers', () => ({ invalidateStatsForWedding: jest.fn() }));

const db = prisma as unknown as {
  gift: Record<'findFirst' | 'update' | 'deleteMany', jest.Mock>;
  family: { findFirst: jest.Mock };
  trackingEvent: { create: jest.Mock };
};

const FAMILY_A = '11111111-1111-4111-8111-111111111111';
const FAMILY_B = '22222222-2222-4222-8222-222222222222';
const gift = {
  id: 'g1',
  wedding_id: 'w1',
  family_id: FAMILY_A,
  amount: 100,
  payment_method: 'BANK_TRANSFER',
  status: 'PENDING',
  transaction_date: new Date('2020-01-01'),
  reference_code_used: 'REF-A',
  auto_matched: true,
};

beforeEach(() => {
  jest.clearAllMocks();
  db.gift.findFirst.mockResolvedValue(gift);
  db.gift.update.mockImplementation(({ data }) => Promise.resolve({ ...gift, ...data }));
  db.gift.deleteMany.mockResolvedValue({ count: 1 });
});

describe('updatePaymentHandler', () => {
  it('returns 404 for a gift of another wedding', async () => {
    db.gift.findFirst.mockResolvedValue(null);
    const response = await updatePaymentHandler('w2', 'g1', { amount: 5 }, 'admin');

    expect(response.status).toBe(404);
    expect(db.gift.findFirst).toHaveBeenCalledWith({ where: { id: 'g1', wedding_id: 'w2' } });
    expect(db.gift.update).not.toHaveBeenCalled();
  });

  it('refuses to move a gift to a family of another wedding', async () => {
    db.family.findFirst.mockResolvedValue(null);
    const response = await updatePaymentHandler('w1', 'g1', { family_id: FAMILY_B }, 'admin');

    expect(response.status).toBe(404);
    expect(db.gift.update).not.toHaveBeenCalled();
  });

  it("drops the previous family's reference code when the gift moves", async () => {
    db.family.findFirst
      .mockResolvedValueOnce({ id: FAMILY_B })
      .mockResolvedValueOnce({ reference_code: 'REF-A' });
    await updatePaymentHandler('w1', 'g1', { family_id: FAMILY_B }, 'admin');

    expect(db.gift.update.mock.calls[0][0].data).toMatchObject({
      reference_code_used: null,
      auto_matched: false,
    });
    expect(db.trackingEvent.create.mock.calls[0][0].data.event_type).toBe('GIFT_UPDATED');
    expect(invalidateStatsForWedding).toHaveBeenCalledWith('w1');
  });

  it('rejects an old date with a translatable code', async () => {
    const response = await updatePaymentHandler(
      'w1', 'g1', { transaction_date: '2019-01-01T00:00:00.000Z' }, 'admin',
    );

    expect((await response.json()).error.code).toBe('TRANSACTION_DATE_TOO_OLD');
  });
});

describe('deletePaymentHandler', () => {
  it('returns 404 and deletes nothing for a gift of another wedding', async () => {
    db.gift.findFirst.mockResolvedValue(null);
    const response = await deletePaymentHandler('w2', 'g1', 'admin');

    expect(response.status).toBe(404);
    expect(db.gift.deleteMany).not.toHaveBeenCalled();
  });

  it('records who deleted the gift and clears caches', async () => {
    const response = await deletePaymentHandler('w1', 'g1', 'admin');

    expect(response.status).toBe(200);
    expect(db.trackingEvent.create.mock.calls[0][0].data).toMatchObject({
      event_type: 'GIFT_DELETED',
      metadata: { admin_id: 'admin', amount: 100 },
    });
    expect(invalidateStatsForWedding).toHaveBeenCalledWith('w1');
  });
});
