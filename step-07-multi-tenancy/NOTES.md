Live server: https://learn-mcp-step-07.yoha.workers.dev/mcp

# Step 07: Multi-Tenant MCP Servers and Databases

## What I built

The Step 06 sales server, made multi-tenant by design. One deployment serves many companies.

- **Tenant module** (`src/tenant.ts`): resolves `{ orgId, userId, role, tier }` once per request. The company comes only from the verified token, and membership and role are read from D1 every time. It also has `tenantKey()`, `tenantObjectName()` and `TenantEnvelope` for later steps.
- **Tenant router** (`src/db.ts`): shared companies use the `step-07` Neon branch with row-level security. An enterprise company uses its own Neon project (`stockroom-enterprise`) through its own Hyperdrive config. Tools do not know which tier they use.
- **New tools:** `list_my_companies`, `get_company_settings`, `update_company_settings`, `invite_member`, `remove_member` and `get_order`.
- **Settings** live in Neon under row-level security and are cached in KV under `org:<orgId>:settings`, cleared on update.
- **Invitations** are accepted on a signed-in page of the server.

## Decisions

- Shared tables with row-level security for most companies, and a dedicated Neon project for the enterprise tier. The comparison is in `TENANCY.md`.
- `control.tenants` records each company's tier. The Worker can only read it, and a missing database binding is an error, never a fall back to the shared database.
- The server sends no email, so an invitation needs a matching email that an operator has marked verified.
- Single sign-on (optional) is not built.
- `compatibility_date` is `2026-12-15`, the newest date the installed test runtime supports, and there is no `nodejs_compat` flag.

## Tests

`npm test` on the Neon `test` branch: 9 files, 96 tests passed. The cross-tenant tests are in `test/tenancy/`.

## How to run it

```
cd step-07-multi-tenancy
npm ci
npm run typecheck
npm test
npm run migrate:all
npm run deploy
```

Local values go in `.dev.vars`, which is not committed.

## What I saw in Claude

- Account A (shared tier): listed its one company as owner, set the sales threshold to 5000, and created order 735 (3 x Notebook A5).
- Account B (enterprise tier): listed only its own company, and asking for order 735 failed with "Your company has no order with that id".
- One user in two companies: I invited A into B's company as a member, then connected as A. The company picker showed both. Choosing B's company, A was a member and the currency change was refused (403) and stayed PKR. Choosing A's own company, A was owner and saw its threshold of 5000. The picker did not loop on the deployed server.
- The invitation was sent from Claude with the `invite_member` tool (`claude-3.png`). It returned a link, and the invited person accepted it on the server's own page.

## What I saw in ChatGPT

Connected the deployed `learn-mcp-step-07` (`/mcp`) endpoint as a custom MCP server in ChatGPT (`YOha MCP step-07`).

- Account A (shared tier): asked "Which companies do I belong to? Show my company settings. Then list my 3 newest orders." ChatGPT showed `YOha Ali Azam's company` as the current connection with the owner role, the settings (PKR, fiscal year from January, sales threshold PKR 5,000), and three orders with order #735 newest.
- Account B (enterprise tier): asked "Which companies do I belong to? Then get order id 735." ChatGPT showed only `YOha Ali 's company` and, for order 735, the server answered "Your company has no order with that id", so company B could not see company A's order.

## Invitation steps done by hand

The server sends no email, so after inviting, I marked the invited person's email as verified in D1 myself (the command is in `TENANCY.md`) before they could accept.

## Practice

Practice: 1 D, 2 B, 3 A, 4 C, 5 B, 6 D, 7 C, 8 A, 9 B, 10 C, 11 A, 12 B, 13 D, 14 A, 15 D

## Reflection

1. Learned: Tenant context comes from the verified token, membership is re-checked on every request, and the router picks shared RLS or a dedicated DB—like Account B being blocked from Account A's order 735.
2. Hard & solved: Setting up Step 07 on a new account and switching from Account A to B while a stale session stuck was tough, solved by clearing site data and disconnecting/reconnecting the connector.
3. Next: I'll read the docs and run small tests on my own to dig deeper into when to use a dedicated database and how per-company SSO works.