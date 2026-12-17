-- Migration 0010: each company's own settings, under the same row-level
-- security rule as its sales data. They live in the company's own database.

create schema if not exists app;

create table if not exists app.company_settings (
  org_id            text primary key check (org_id <> ''),
  currency          text not null default 'PKR' check (currency ~ '^[A-Z]{3}$'),
  fiscal_year_start int not null default 1 check (fiscal_year_start between 1 and 12),
  sales_threshold   numeric(12,2) not null default 0 check (sales_threshold >= 0),
  updated_by        text not null,
  updated_at        timestamptz not null default now()
);

alter table app.company_settings enable row level security;
alter table app.company_settings force row level security;
create policy tenant_isolation on app.company_settings for all to public
  using (org_id = nullif(current_setting('app.tenant_id', true), ''))
  with check (org_id = nullif(current_setting('app.tenant_id', true), ''));

grant usage on schema app to stockroom_connector;
grant select, insert, update on app.company_settings to stockroom_connector;
