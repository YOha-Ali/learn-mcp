-- Migration 0006: the role the Worker connects as.
--
-- Until now one all-powerful role (neondb_owner) did everything. From now on:
--   * neondb_owner runs migrations only.
--   * stockroom_connector is what the deployed Worker uses. It can read and
--     write company data, and nothing else: it cannot create or drop tables,
--     cannot TRUNCATE, cannot call the loader, and does NOT bypass row-level
--     security (NOBYPASSRLS).
--
-- Roles made in the Neon console get BYPASSRLS through neon_superuser. A role
-- made with SQL like this one does not, which is exactly why it is made here.
-- The role is created WITHOUT a password: a password in a migration would end
-- up in git. scripts/set-connector-password.mjs sets it from .dev.vars.

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'stockroom_connector') then
    create role stockroom_connector login nosuperuser nocreatedb nocreaterole noinherit nobypassrls;
  end if;
end
$$;

-- lets the migration user act as the connector, so tests can try its limits
grant stockroom_connector to current_user;

do $$
begin
  execute format('grant connect on database %I to stockroom_connector', current_database());
end
$$;

revoke create on schema public from public;
revoke create on schema public from stockroom_connector;
grant usage on schema public to stockroom_connector;

-- only the five company tables, only these four actions (no TRUNCATE, no REFERENCES)
grant select, insert, update, delete
  on categories, customers, products, orders, order_items
  to stockroom_connector;

-- the shared sample spreadsheet is read-only
grant usage on schema staging to stockroom_connector;
grant select on all tables in schema staging to stockroom_connector;
