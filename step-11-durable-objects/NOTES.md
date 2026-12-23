https://learn-mcp-step-11.yoha.workers.dev/mcp


## What I built

Step 11 gives every signed-in person their own Durable Object, `UserState` (SQLite storage), so the server can remember things between messages even though each request runs on a fresh, stateless server.

- **A draft order.** `add_to_draft` builds an order over several messages (customer, products, quantities; quantities are added to a product that is already there). `view_draft` shows it with today's list prices. `clear_draft` throws it away. `submit_draft` saves it as one real order and clears the draft.
- **A rate limit.** Every tool that changes data first counts one call in the person's own object: at most 20 a minute, exact. After that the tool answers with an error that says how many seconds to wait, and changes nothing. Reading tools are not limited.
- **A clean-up alarm.** A draft that is left alone for 24 hours is cleared by an alarm in the same object.

## Choices I made

- **One object per person, named from the token.** The name is `org:<orgId>:user:<userId>`, built by `tenantObjectName` from the verified token, never from tool input. The same user id in two companies is two different objects, so a draft or a count can never cross companies.
- **The draft holds names and quantities, never prices.** Prices and customers are read from the company's own rows (through `forTenant`, `org_id = $1` and row-level security) when the draft is viewed or submitted, so an old price can never end up in an order.
- **A draft is saved only once.** `submit_draft` saves the order with the reference `DRAFT-<draft id>`. The database already allows each reference once per company (`unique (org_id, order_ref)`), so submitting twice, or two submits at the same moment, finds the order that exists instead of making a second one.
- **The limit fails closed.** If the limit cannot be checked, the write does not run.
- **Old authority is not trusted.** A draft is kept by the object, but the person's membership is checked on every request, so someone who was removed from the company cannot reach their draft.
- **One place makes orders.** `create_order` and `submit_draft` both use `placeOrder` in `src/orders.ts`.
- **Only `BETTER_AUTH_SECRET` is a Worker secret.** I deploy with `.dev.vars.deploy`, which holds only that line.
- **Shared Hyperdrive.** My Cloudflare account is at its limit of 10 Hyperdrive configs, so the enterprise database uses step 10's enterprise config (the same database, caching off). I did not delete any earlier step's resources, because those servers must keep working until they are graded.

## How to run it

```
npm ci
npm run typecheck
npm test                      # uses the Neon "test" branch (it wipes it)
npm run deploy -- --secrets-file .dev.vars.deploy
```

This step has no new database migration. The Neon branch `step-11` is a copy of `step-10`.

## Tests

- 14 test files, 207 tests pass on my Neon test branch. The 41 new ones are in `test/user-state.spec.ts` (19, no database) and `test/drafts.spec.ts` (22, through the MCP handler and Postgres).
- They check: how each object is named and that two companies never share one; that exactly 20 calls get through when 30 arrive at the same moment; that the limit opens again after a minute; that a draft adds, removes and caps quantities and lines; the 24 hour alarm; that the draft holds no prices; that a repeated or simultaneous submit makes one order; that a removed member cannot reach their draft; and that all nine tools that change data are limited while reading is not.
- The tests were also checked by breaking the code on purpose in six ways (limit off by one, object name without the company, no order reference, no limit on `create_order`, alarm that never clears, clear without checking the draft id). Each time at least one test failed.

## Client behaviour

- **Claude:** built the draft over several messages and kept it between them (quantities were added: 2 + 2 = 4 A4 Paper Ream), then submitted it as one order with a `DRAFT-...` reference. It asks for approval on every call to `clear_draft`, because that tool is marked destructive. When I asked for 30 `clear_draft` calls in parallel, 20 went through and 10 were refused with the rate-limit message and wait times from 43 down to 36 seconds. Asking for 25 calls one after another did not hit the limit, because they took more than a minute.
- **ChatGPT:** built the draft over several messages and kept it between them (2 A4 Paper Ream, then 3 Notebook A5 added in a second message, shown together with today's list prices and a total of 2,500), and submitted it. A request for 30 parallel calls stopped at ChatGPT's own tool-execution limit; a batch of 10 was refused by the server's rate limit, with wait times from 18 down to 2 seconds. ChatGPT shows the refusal as `INVALID_ARGUMENT`.
- The limit is per person, not per client: the same user in Claude and in ChatGPT shares one count.

## Screenshots

`claude.png`, `claude-1.png` to `claude-4.png`, `chatgpt.png`, `chatgpt-1.png`, `chatgpt-2.png`

## Practice

Practice: 1A, 2D, 3B, 4C, 5B, 6D, 7A, 8B, 9C, 10C, 11D, 12B, 13A, 14C, 15D

## Reflection

1. I learned that a Durable Object gives each person one object that remembers things between messages, named from the verified token so two companies never share one, and that because it handles one call at a time it counts the rate limit exactly.
2. The hard part was Cloudflare: my account hit its limit of 10 Hyperdrive configs, so I could not create the enterprise one; I did not delete any earlier step's resources, and reused step 10's enterprise config (same database, caching off), then noted it in these notes.
3. Next I will learn how a Durable Object can sleep and wake up cheaply (hibernation) and how to use WebSockets with one.
