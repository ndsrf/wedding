-- AlterTable (seat order of the couple's two synthetic seats at their table; NULL = first two seats)
ALTER TABLE "weddings"
  ADD COLUMN IF NOT EXISTS "couple_member_1_seat_index" INTEGER,
  ADD COLUMN IF NOT EXISTS "couple_member_2_seat_index" INTEGER;
