-- Migration 0016: sales reports as MCP tasks (step 14).
--
-- Additive for the older steps: it adds columns with defaults and only WIDENS
-- the list of allowed states, so code that knows nothing about them still works.

alter table app.reports
  add column if not exists to_year     integer check (to_year between 2000 and 2100),
  add column if not exists order_count integer,
  add column if not exists pages_done  integer not null default 0,
  add column if not exists updated_at  timestamptz not null default now();

alter table app.reports drop constraint if exists reports_state_check;
alter table app.reports add constraint reports_state_check check (state in (
  'building', 'awaiting_confirmation', 'awaiting_approval',
  'published', 'refused', 'expired', 'failed', 'cancelled'));
