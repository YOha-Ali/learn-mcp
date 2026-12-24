-- Migration 0009: which database each company uses.
--
-- The table lives in its own schema because it is routing information, not a
-- company's business data. The Worker may only READ it, so no tool can move a
-- company to another tier. A company with no row is on the shared tier.

create schema if not exists control;

create table if not exists control.tenants (
  org_id     text primary key check (org_id <> ''),
  tier       text not null check (tier in ('shared', 'enterprise')),
  db_binding text not null,
  check (
    (tier = 'shared' and db_binding = 'HYPERDRIVE')
    or (tier = 'enterprise' and db_binding ~ '^HYPERDRIVE_[A-Z0-9_]+$')
  )
);

alter table control.tenants enable row level security;
alter table control.tenants force row level security;
create policy tenant_isolation on control.tenants for all to public
  using (org_id = nullif(current_setting('app.tenant_id', true), ''))
  with check (org_id = nullif(current_setting('app.tenant_id', true), ''));

grant usage on schema control to stockroom_connector;
grant select on control.tenants to stockroom_connector;
