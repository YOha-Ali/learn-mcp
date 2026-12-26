-- Migration 0013: each company's own sales playbook, served as a skill.
-- It is plain data written by the company's admins (targets, product terms and
-- sign-off steps). It lives in the company's own database under the same
-- row-level security rule as the rest of its data, and it is never run as code.

create schema if not exists app;

create table if not exists app.company_playbook (
  org_id         text primary key check (org_id <> ''),
  sales_targets  text not null default '' check (char_length(sales_targets) <= 1000),
  product_terms  text not null default '' check (char_length(product_terms) <= 1000),
  sign_off_steps text not null default '' check (char_length(sign_off_steps) <= 1000),
  updated_by     text not null,
  updated_at     timestamptz not null default now()
);

alter table app.company_playbook enable row level security;
alter table app.company_playbook force row level security;
create policy tenant_isolation on app.company_playbook for all to public
  using (org_id = nullif(current_setting('app.tenant_id', true), ''))
  with check (org_id = nullif(current_setting('app.tenant_id', true), ''));

grant usage on schema app to stockroom_connector;
grant select, insert, update on app.company_playbook to stockroom_connector;
