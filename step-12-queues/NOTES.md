https://learn-mcp-step-12.yoha.workers.dev/mcp


## What I built

Step 12 adds bulk order import in the background with Cloudflare Queues.

- **`bulk_import_orders`** takes CSV text, checks the header and size (500 rows, 50,000 bytes), records the import in Neon, puts the rows on a queue in batches of 50 and returns an import ID straight away.
- **The consumer** (a `queue()` handler in the same Worker) checks each row and writes the good orders. Bad rows are recorded with a reason.
- **The dead-letter queue** has its own consumer, which marks rows that ran out of tries as failed, so an import does not stay unfinished.
- **`get_import_status`** shows rows done, rows failed with reasons (first 20) and whether the import is finished, for my own imports only.

## Choices I made

- **Only owners and admins can import.** A bulk import writes many orders at once.
- **The tenant envelope travels with every message** (company, user, request ID) and never a role. The consumer reads the role from the database again right before writing. A removed or demoted user's remaining batches are refused.
- **No duplicates.** Each order's reference is the import ID plus the row number, which the database allows once per company. Rows that already have a result are skipped.
- **Retry only what can succeed.** A bad row is recorded as failed. A database or network error retries that one message (3 retries, 30 seconds apart) before it goes to the dead-letter queue.
- **Counts are counted, not stored**, so a repeated message cannot count a row twice.
- **Failure reasons never repeat the file's text**, because imported data must not be read as instructions.
- **Shared database.** My Cloudflare account is at its limit of 10 Hyperdrive configs, so step 12 uses step 11's two configs: step 11's Neon branch and the enterprise database. It has no Neon branch of its own. Migration `0014` only adds two tables. Step 12 has its own D1, so my company here has a new ID and its orders are separate under row-level security. I did not delete any earlier step's resources.
- **Only `BETTER_AUTH_SECRET` is a Worker secret.**

## File uploads (looking ahead)

Today the CSV travels as text inside the tool call, so it passes through the model's context and has to stay small. With MCP's experimental File Uploads extension, `bulk_import_orders` could give the client a pre-signed upload address for R2 under an `org:<orgId>:` key. The file would go there directly, and the tool would receive only a reference to it. The consumer would still check every row and the user's role.

## How to run it

```
npm ci
npm run typecheck
npm run migrate:all
npm test                      # uses the Neon "test" branch (it wipes it)
npm run deploy -- --secrets-file .dev.vars.deploy
```

## Tests

- 16 test files, 235 tests pass on my Neon test branch. 28 are new, in `test/csv.spec.ts` and `test/imports.spec.ts`.
- They check: batches and the tenant envelope; duplicate delivery, also twice at once; removal and demotion in the middle of an import; that a message cannot write into another company or act for another user; bad rows; the dead-letter queue; and that one failed message does not redo the others.
- The code was broken on purpose in 14 ways (on a local Postgres). One (not skipping rows that already had a result) was missed at first; a test was added and then it failed as it should.

## Client behaviour

- **Claude:** imported the sample CSV: 3 of 7 rows, 4 failed (rows 3 to 6) with reasons. It warned that uploading the whole file again would create the imported rows a second time.
- **ChatGPT:** the same file gave the same result. A CSV with a wrong header was refused and nothing was imported; ChatGPT labelled this `INVALID_ARGUMENT`.
- **Queues:** after the tests, both the import queue and the dead-letter queue had a backlog of 0.

## Screenshots

`claude.png`, `chatgpt.png`, `chatgpt-1.png` 

## Practice

Practice: 1B, 2D, 3A, 4C, 5D, 6B, 7A, 8C, 9D, 10A, 11B, 12A, 13B, 14D, 15C

## Reflection

1. I learned that a queue lets a tool answer straight away while the same Worker imports rows in the background, and because a message can arrive more than once, the import ID plus row number must stop it from creating a second order.
2. The hard part was Cloudflare's limit of 10 Hyperdrive configs, so I did not delete anything and shared step 11's database, checked that the Hyperdrive hosts matched the migrated databases, and added only new tables.
3. Next I will learn Cloudflare Workflows, to see how a job with ordered steps and waits differs from a queue of independent messages.
