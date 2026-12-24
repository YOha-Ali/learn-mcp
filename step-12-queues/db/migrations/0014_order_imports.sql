-- Migration 0014: bulk order imports (step 12).
--
-- app.imports holds one row per upload. app.import_rows holds one row per CSV
-- line once the queue consumer has dealt with it: done or failed, with why.
-- The counts a user sees are COUNTED from import_rows, never kept in a counter,
-- so a message that arrives twice cannot count a line twice.
--
-- This migration only adds tables, so an older step that shares this database
-- keeps working.

create schema if not exists app;

create table if not exists app.imports (
  org_id         text not null check (org_id <> ''),
  id             uuid not null,
  created_by     text not null,
  created_at     timestamptz not null default now(),
  total_rows     integer not null check (total_rows between 1 and 500),
  -- set when the import was stopped, for example because its starter was removed
  refused_reason text check (char_length(refused_reason) <= 300),
  primary key (org_id, id)
);

create table if not exists app.import_rows (
  org_id     text not null check (org_id <> ''),
  import_id  uuid not null,
  row_number integer not null check (row_number >= 1),
  outcome    text not null check (outcome in ('done', 'failed')),
  reason     text check (char_length(reason) <= 300),
  primary key (org_id, import_id, row_number),
  foreign key (org_id, import_id) references app.imports (org_id, id) on delete cascade
);

alter table app.imports enable row level security;
alter table app.imports force row level security;
create policy tenant_isolation on app.imports for all to public
  using (org_id = nullif(current_setting('app.tenant_id', true), ''))
  with check (org_id = nullif(current_setting('app.tenant_id', true), ''));

alter table app.import_rows enable row level security;
alter table app.import_rows force row level security;
create policy tenant_isolation on app.import_rows for all to public
  using (org_id = nullif(current_setting('app.tenant_id', true), ''))
  with check (org_id = nullif(current_setting('app.tenant_id', true), ''));

grant usage on schema app to stockroom_connector;
grant select, insert, update on app.imports to stockroom_connector;
grant select, insert on app.import_rows to stockroom_connector;
