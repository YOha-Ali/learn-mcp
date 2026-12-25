-- Migration 0015: yearly sales reports built by a Workflow (step 13).
--
-- One row per run; its id is also the Workflow instance id. Only adds a table,
-- so older steps that share this database keep working.

create schema if not exists app;

create table if not exists app.reports (
  org_id       text not null check (org_id <> ''),
  id           uuid not null,
  created_by   text not null,
  created_at   timestamptz not null default now(),
  year         integer not null check (year between 2000 and 2100),
  state        text not null default 'building'
               check (state in ('building', 'awaiting_approval', 'published', 'refused', 'expired', 'failed')),
  step         text not null default 'queued' check (char_length(step) <= 60),
  reason       text check (char_length(reason) <= 300),
  summary      jsonb,
  approved_by  text,
  published_at timestamptz,
  primary key (org_id, id)
);

alter table app.reports enable row level security;
alter table app.reports force row level security;
create policy tenant_isolation on app.reports for all to public
  using (org_id = nullif(current_setting('app.tenant_id', true), ''))
  with check (org_id = nullif(current_setting('app.tenant_id', true), ''));

grant usage on schema app to stockroom_connector;
grant select, insert, update on app.reports to stockroom_connector;
