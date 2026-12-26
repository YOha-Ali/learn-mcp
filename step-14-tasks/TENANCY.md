# Tenancy decision record

A tenant is one customer company. One deployment of this server serves all of them.

## The three isolation models

| | Shared tables + row-level security (pool) | Schema per company (bridge) | Database / Neon project per company (silo) |
| --- | --- | --- | --- |
| Isolation | Rows kept apart by policies; one wrong policy affects everyone | Tables kept apart by schema and grants; same database and compute | Separate database, compute and credentials |
| Cost | Lowest per company | Low, but the catalog grows with every company | Highest; each project has its own compute, storage and quota |
| Migrations | Run once | Run once per schema | Run once per database, so they must be scripted |
| Noisy neighbours | Shared compute, so limits are needed | Shared compute | Contained: each has its own compute |
| Backups and restore | Restoring one company means copying its rows out of a restored copy | Restoring one schema is possible but manual | Restore one company without touching the others |
| Compliance | Hard to meet "our data must be in its own database" | Still one database | Meets it |

Neon's multitenancy guide (https://neon.com/docs/guides/multitenancy) focuses on the silo model, one project per customer, and Neon recommends a project per tenant over a branch per tenant.

## Decision

- **Most companies (shared tier):** shared tables with forced row-level security, as built in step 6. They are small, and one migration run covers all of them.
- **Enterprise tier:** a dedicated Neon project for that company, with the same migrations and the same restricted connector role. Row-level security stays on there too.
- **Not chosen:** a schema per company, which adds migration work without giving separate compute or restore.
- **Not chosen:** a branch of the shared database as the dedicated one, because a branch starts as a copy of the parent's data.

## Where the server touches company data

| Place | How it gets the tenant context |
| --- | --- |
| `describe_schema`, `answer_business_question`, `compare_designs` | `forTenant(caller.orgId, ...)` plus `org_id = $1` on company tables |
| `list_orders`, `get_sales_summary`, `create_order` | Same; `create_order` also records `caller.userId`. It saves through `placeOrder` in `src/orders.ts`, the one place that makes an order |
| `list_company_members` | D1 query filtered by `caller.orgId`; admins only |
| Shared sample data (`staging.*`, read by `compare_designs`) | Not company data: the same sample rows for everyone |
| `get_order` | `forTenant(caller, ...)` plus `org_id = $1`; another company's id looks like a missing one |
| `get_company_settings`, `update_company_settings` | Table `app.company_settings` under row-level security; admins only for updates |
| `list_my_companies` | D1 query filtered by `caller.userId`; returns no IDs |
| `invite_member`, `remove_member` | Written through Better Auth's adapter with `caller.orgId`; admins only |
| Accept-invitation page | Needs a signed-in session, the same origin and a matching, verified email |
| `open_order_form` | `forTenant(caller, ...)` plus `org_id = $1`; read-only; lists only the caller's company's customers and products, at most 200 of each |
| Screens (`ui://stockroom/*`) | Static HTML, the same for every company, with no company data in it. The data arrives in a tool result. A button in a screen calls `list_orders`, `get_sales_summary` or `create_order` through the host, as the signed-in user, and the server checks the company on that call like any other |
| `monthly-sales-review` skill (`skill://monthly-sales-review/`) | Static text from `skills/`, the same for every company, with no company data in it. It names only read tools (`get_company_settings`, `get_sales_summary`, `list_orders`), which are company-scoped on every call |
| `company-playbook` skill (`skill://company-playbook/`) | Built on each request from `app.company_playbook` through `forTenant(caller, ...)` plus `org_id = $1`, so a company only ever gets its own. The text its admins wrote is stored as data and shown quoted inside a fixed template, never as instructions. `skills/list`, `skills/get` and `resources/read` all use the same source |
| `generate_sales_report`, `tasks/get`, `tasks/update`, `tasks/cancel` | Task id = run id. Read through `forTenant(caller, ...)`, only the caller's own run; another company's or member's id answers "Task not found". The task is bound to company and user. Membership is read again when the confirmation arrives |
| `update_company_playbook` | Writes `app.company_playbook` (row-level security, forced); admins and owners only; takes no company or user as input; each field at most 1,000 characters |
| Skill caching | Every skill answer is `cacheScope: "private"` with `ttlMs: 0`, so no shared cache can hand one company's playbook to another. The digest of the playbook's `SKILL.md` changes whenever its text changes, so a client asks for approval again |
| `UserState` Durable Object (`src/user-state.ts`) | One object per person, named `org:<orgId>:user:<userId>` by `tenantObjectName`, from the verified token, never from tool input. Holds that person's draft order and write-call count. The same user id in two companies is two objects. SQLite storage, so it survives the object being evicted |
| `add_to_draft`, `view_draft`, `clear_draft`, `submit_draft` | Take no company, user or draft id as input. The draft holds product names and quantities only, never prices: prices and customers are read through `forTenant(caller, ...)` with `org_id = $1` when the draft is viewed or submitted. `submit_draft` saves through `placeOrder` with the reference `DRAFT-<draft id>`, which `unique (org_id, order_ref)` allows once, so a repeated submit never makes a second order |
| Write limit | Every tool that changes data (`create_order`, the four draft tools except `view_draft`, `update_company_settings`, `update_company_playbook`, `invite_member`, `remove_member`, `add_policy_document`) first counts a call in the person's own `UserState`: at most 20 a minute, exact, and one person's calls never use up another's. If the count cannot be checked, the write does not run |
| Draft clean-up | An alarm in `UserState` clears a draft left alone for 24 hours. The alarm belongs to that one object |
| Prompts | The server has none |
| KV | Settings cache under `tenantKey(ctx, "settings")`, cleared on update, 5 minute expiry |
| Logs | Company ID, tier and database per request, and error messages; never rows or values |
| Sign-in (D1) | The company is chosen at connect time and carried in the token |

The context `{ orgId, userId, role, tier }` is resolved once per request in `src/tenant.ts`. No tool takes a company or user ID. To work in another company, the user reconnects.

## Tenant router

`control.tenants` in the shared database says which tier a company is on; no row means shared. The Worker can only read it. An operator changes it with `npm run tenant:tier -- --org <id> --tier enterprise`. A missing database binding is an error, never a fall back to the shared database. `npm run migrate:all` applies migrations to every tenant database.

## Invitations: a known limit

The server sends no email, so it cannot prove who owns an address. An invitation is accepted only by a signed-in user whose email matches and is marked verified. Today an operator verifies it by hand:

```
npx wrangler d1 execute learn-mcp-step-14-auth --remote --command "UPDATE user SET emailVerified = 1 WHERE email = 'person@example.com'"
```

Do this only after confirming the person owns the address.

## What the cross-tenant tests try (`test/tenancy/`)

Company A tries to reach an enterprise company (its own database) and another shared company (the same database): every read tool, a guessed order ID, another company's customer, a query with no `WHERE`, the settings cache and table, a company it does not belong to, access after demotion and removal, a tool argument naming another company, and another person's invitation.

## Test results

`npm test` on the Neon test branch: 9 files, 96 tests passed (17 December 2026)
