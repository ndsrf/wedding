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
 * given money: a physical gift makes a family count as giving, but has no value
 * to average. Gifts count whatever their status; the pending part of the total
 * is reported separately. The per-method breakdown applies the same rules to the gifts
 * of one method, so a family that used two methods counts in both.
 */

import type { GiftBreakdown, GiftGroupStats, GiftSummary } from '@/types/api';
import { GIFT_METHODS, PHYSICAL_GIFT, type GiftMethod } from './methods';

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
  const givingFamilyIds = new Set(gifts.map((g) => g.family_id));
  // Only families that gave money
  const centsByFamily = new Map<string, number>();
  let totalCents = 0;
  for (const gift of gifts) {
    if (gift.payment_method === PHYSICAL_GIFT) continue;
    const cents = toCents(gift.amount);
    totalCents += cents;
    centsByFamily.set(gift.family_id, (centsByFamily.get(gift.family_id) ?? 0) + cents);
  }

  const emptyGroup = () => ({
    families: 0,
    guests: 0,
    givingFamilies: 0,
    givingGuests: 0,
    moneyFamilies: 0,
    moneyGuests: 0,
    cents: 0,
  });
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

    if (givingFamilyIds.has(family.id)) {
      stats.givingFamilies += 1;
      stats.givingGuests += guests;
    }

    const cents = centsByFamily.get(family.id);
    if (cents !== undefined) {
      stats.moneyFamilies += 1;
      stats.moneyGuests += guests;
      stats.cents += cents;
    }
  }

  const finish = ({
    cents,
    moneyFamilies,
    moneyGuests,
    ...stats
  }: ReturnType<typeof emptyGroup>): GiftGroupStats => ({
    ...stats,
    totalAmount: cents / 100,
    averagePerFamily: moneyFamilies ? cents / moneyFamilies / 100 : 0,
    averagePerGuest: moneyGuests ? cents / moneyGuests / 100 : 0,
  });

  return {
    totalAmount: totalCents / 100,
    attending: finish(groups.attending),
    declined: finish(groups.declined),
    unconfirmed: finish(groups.unconfirmed),
  };
}
