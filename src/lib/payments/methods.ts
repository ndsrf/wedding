/**
 * Ways a gift can be received. A subset of the Prisma PaymentMethod enum
 * (kept free of Prisma imports so client components can use it).
 */
export const GIFT_METHODS = ['CASH', 'BANK_TRANSFER', 'BIZUM', 'REVOLUT', 'PAYPAL'] as const;

export type GiftMethod = (typeof GIFT_METHODS)[number];

/** English labels for spreadsheet exports, whose headers and values are in English */
export const GIFT_METHOD_EXPORT_LABELS: Record<GiftMethod, string> = {
  CASH: 'Cash',
  BANK_TRANSFER: 'Bank transfer',
  BIZUM: 'Bizum',
  REVOLUT: 'Revolut',
  PAYPAL: 'PayPal',
};

export const DEFAULT_GIFT_METHOD: GiftMethod = 'BANK_TRANSFER';
