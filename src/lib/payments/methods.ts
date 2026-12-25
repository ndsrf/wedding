/**
 * Ways a gift can be received. A subset of the Prisma PaymentMethod enum
 * (kept free of Prisma imports so client components can use it).
 */
export const GIFT_METHODS = ['CASH', 'BANK_TRANSFER', 'BIZUM', 'REVOLUT', 'PAYPAL', 'PHYSICAL_GIFT'] as const;

export type GiftMethod = (typeof GIFT_METHODS)[number];

/** An object rather than money: always stored with amount 0 and left out of averages */
export const PHYSICAL_GIFT = 'PHYSICAL_GIFT' satisfies GiftMethod;

/** English labels for spreadsheet exports, whose headers and values are in English */
export const GIFT_METHOD_EXPORT_LABELS: Record<GiftMethod, string> = {
  CASH: 'Cash',
  BANK_TRANSFER: 'Bank transfer',
  BIZUM: 'Bizum',
  REVOLUT: 'Revolut',
  PAYPAL: 'PayPal',
  PHYSICAL_GIFT: 'Physical gift',
};

export const DEFAULT_GIFT_METHOD: GiftMethod = 'BANK_TRANSFER';
