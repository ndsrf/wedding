-- Existing gifts are all bank transfers, which the column default fills in
ALTER TABLE "gifts" ADD COLUMN "payment_method" "PaymentMethod" NOT NULL DEFAULT 'BANK_TRANSFER';
