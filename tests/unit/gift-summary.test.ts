import { buildGiftSummary } from '@/lib/payments/summary';

const family = (id: string, ...attending: (boolean | null)[]) => ({
  id,
  members: attending.map((a) => ({ attending: a })),
});

describe('buildGiftSummary', () => {
  const summary = buildGiftSummary(
    [
      family('a', true, true, false), // coming: 2 guests
      family('b', true), // coming, no gift
      family('c', false, false), // declined
      family('d', null, false), // unconfirmed
    ],
    [
      { family_id: 'a', amount: 100.1, payment_method: 'BIZUM', status: 'PENDING' },
      { family_id: 'a', amount: 50.2, payment_method: 'CASH', status: 'CONFIRMED' },
      { family_id: 'c', amount: 60, payment_method: 'CASH', status: 'CONFIRMED' },
    ],
  );

  it('counts who has given among those attending', () => {
    expect(summary.attending).toMatchObject({
      families: 2,
      guests: 3,
      givingFamilies: 1,
      givingGuests: 2,
    });
  });

  it('averages over the families that have given', () => {
    expect(summary.attending.averagePerFamily).toBe(150.3);
    expect(summary.attending.averagePerGuest).toBe(75.15);
    expect(summary.declined.averagePerGuest).toBe(30);
  });

  it('splits by method, listing only methods that have gifts', () => {
    expect(summary.byMethod.map((m) => [m.method, m.totalAmount])).toEqual([
      ['CASH', 110.2],
      ['BIZUM', 100.1],
    ]);
    expect(summary.byMethod[1].attending.averagePerGuest).toBe(50.05);
  });

  it('reports the pending part of the total', () => {
    expect(summary.pendingAmount).toBe(100.1);
  });

  it('counts physical gifts as given but leaves them out of the averages', () => {
    const { attending, byMethod } = buildGiftSummary(
      [family('a', true, true), family('b', true), family('c', true), family('d', true)],
      [
        { family_id: 'a', amount: 100, payment_method: 'CASH', status: 'CONFIRMED' },
        { family_id: 'a', amount: 0, payment_method: 'PHYSICAL_GIFT', status: 'CONFIRMED' },
        { family_id: 'b', amount: 0, payment_method: 'PHYSICAL_GIFT', status: 'PENDING' },
        { family_id: 'c', amount: 50, payment_method: 'BIZUM', status: 'CONFIRMED' },
      ],
    );

    expect(attending).toMatchObject({
      families: 4,
      givingFamilies: 3,
      givingGuests: 4,
      totalAmount: 150,
      averagePerFamily: 75,
      averagePerGuest: 50,
    });
    expect(byMethod.find((m) => m.method === 'PHYSICAL_GIFT')?.attending.givingFamilies).toBe(2);
  });

  it('totals every gift and returns zero averages for empty groups', () => {
    expect(summary.totalAmount).toBe(210.3);
    expect(summary.unconfirmed).toMatchObject({ families: 1, averagePerFamily: 0 });
  });
});
