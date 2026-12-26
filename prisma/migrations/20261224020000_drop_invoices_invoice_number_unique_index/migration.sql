-- Migration 20260405000002 meant to make invoice numbers unique per planner and
-- dropped the old global rule with DROP CONSTRAINT. It was created as an index
-- (20260318000001), so that did nothing and two planners could not use the same
-- number. invoices_planner_id_invoice_number_key stays in place.
DROP INDEX IF EXISTS "invoices_invoice_number_key";
