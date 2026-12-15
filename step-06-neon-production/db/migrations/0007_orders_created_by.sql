-- Migration 0007: remember which signed-in user created an order.
-- Nullable, because orders loaded from the sample spreadsheet have no creator.

alter table orders add column created_by text;
