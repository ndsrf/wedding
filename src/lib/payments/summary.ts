/**
 * Gift statistics for the payments page.
 *
 * Families are grouped by RSVP answer:
 *  - attending:   at least one member is coming
 *  - declined:    every member answered that they are not coming
 *  - unconfirmed: nobody is coming yet, but somebody has not answered
 *
 * "Guests" means the members who are coming for attending families, and every
 * member for the other two groups. Averages only consider families that have
 * given a gift. Gifts count whatever their status; the pending part of the total
 * is reported separately. The per-method breakdown applies the same rules to the gifts
 * of one method, so a family that used two methods counts in both.
 */

import type { GiftBreakdown, GiftGroupStats, GiftSummary } from '@/types/api';
import { GIFT_METHODS, type GiftMethod } from './methods';

interface SummaryFamily {
  id: string;
  members: { attending: boolean | null }[];
}

interface SummaryGift {
  family_id: string;
  amount: number;
  payment_method: GiftMethod;
  status: 'PENDING' | 'RECEIVED' | 'CONFIRMED';
}

type Group = 'attending' | 'declined' | 'unconfirmed';

const toCents = (amount: number) => Math.round(amount * 100);

export function buildGiftSummary(families: SummaryFamily[], gifts: SummaryGift[]): GiftSummary {
  const byMethod = GIFT_METHODS.flatMap((method) => {
    const matching = gifts.filter((g) => g.payment_method === method);
    return matching.length ? [{ method, ...buildBreakdown(families, matching) }] : [];
  });

  const pendingCents = gifts
    .filter((g) => g.status === 'PENDING')
    .reduce((sum, g) => sum + toCents(g.amount), 0);

  return { ...buildBreakdown(families, gifts), pendingAmount: pendingCents / 100, byMethod };
}

function buildBreakdown(families: SummaryFamily[], gifts: SummaryGift[]): GiftBreakdown {
  const centsByFamily = new Map<string, number>();
  let totalCents = 0;
  for (const gift of gifts) {
    const cents = toCents(gift.amount);
    totalCents += cents;
    centsByFamily.set(gift.family_id, (centsByFamily.get(gift.family_id) ?? 0) + cents);
  }

  const emptyGroup = () => ({ families: 0, guests: 0, givingFamilies: 0, givingGuests: 0, cents: 0 });
  const groups: Record<Group, ReturnType<typeof emptyGroup>> = {
    attending: emptyGroup(),
    declined: emptyGroup(),
    unconfirmed: emptyGroup(),
  };

  for (const family of families) {
    const coming = family.members.filter((m) => m.attending === true).length;
    let group: Group = 'unconfirmed';
    if (coming > 0) group = 'attending';
    else if (family.members.length > 0 && family.members.every((m) => m.attending === false)) {
      group = 'declined';
    }

    const guests = group === 'attending' ? coming : family.members.length;
    const stats = groups[group];
    stats.families += 1;
    stats.guests += guests;

    const cents = centsByFamily.get(family.id);
    if (cents !== undefined) {
      stats.givingFamilies += 1;
      stats.givingGuests += guests;
      stats.cents += cents;
    }
  }

  const finish = ({ cents, ...stats }: ReturnType<typeof emptyGroup>): GiftGroupStats => ({
    ...stats,
    totalAmount: cents / 100,
    averagePerFamily: stats.givingFamilies ? cents / stats.givingFamilies / 100 : 0,
    averagePerGuest: stats.givingGuests ? cents / stats.givingGuests / 100 : 0,
  });

  return {
    totalAmount: totalCents / 100,
    attending: finish(groups.attending),
    declined: finish(groups.declined),
    unconfirmed: finish(groups.unconfirmed),
  };
}
