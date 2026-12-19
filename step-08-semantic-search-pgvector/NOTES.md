Live server: https://learn-mcp-step-08.yoha.workers.dev/mcp

Project defence video: (https://drive.google.com/file/d/1XrvT9j53ohA08A2sWauF5RjQI4VJhKvM/view?usp=sharing)

# Step 08: Search by Meaning with pgvector

## What I built

The Step 07 multi-tenant sales server, now able to answer questions from each company's own documents. Every answer cites the document and line it came from, and the search says "not covered" when nothing is close enough.

- **Migration `0011_pgvector.sql`:** enables pgvector, adds `policy_documents` and `policy_passages` (`org_id`, document, line, text, `embedding vector(1024)`) and a `description` and `description_embedding` on `products`. Both new tables use forced row-level security with `USING` and `WITH CHECK`, like every other company table. `0012_vector_indexes.sql` adds HNSW indexes and a words index.
- **Embeddings:** `bge-m3` on Workers AI through the `AI` binding, with `embed()` in `src/embed.ts`. It fails loudly unless every vector has exactly 1,024 numbers. A deterministic test embedder (chosen by the `EMBEDDER` variable, only set in the test config) keeps unit tests free of the network.
- **Policies:** two sets in `data/policies/`, one passage per numbered rule, with the line number kept. The `standard` set lets staff give 10% without approval, the `strict` set only 5%.
- **Tools:** `search_sales_policy` (up to three cited passages, or `abstained: true`), `find_products` (by meaning, with search by words beside it) and `add_policy_document` (admin only, replaces the earlier version in one transaction).
- **Scripts on my machine:** `npm run embed`, `npm run eval:retrieval` and `npm run explain`.
- **Moved to the Cloudflare CLI.** The bootcamp changed from Wrangler to `cf`, so this step uses `cloudflare.config.ts`, Cloudflare's Vite plugin and `cf deploy`, converted from Step 07.

## Decisions

- **One passage per rule**, not fixed-size chunks, so a match is a rule that can be cited. A passage that mixed three rules made the model blend them.
- **Threshold 0.55** for `bge-m3`. In the real run, the answerable questions' best passages scored 0.672 to 0.855 and the two off-topic questions scored 0.408 and 0.480, so 0.55 sits in the gap. The test embedder has its own scale, so it has its own threshold (0.25).
- **Search by words was added for products.** Codes and sizes such as `5L` and `A5` live in product names, and an embedding of the description blurs them. Meaning alone found 4 of 6 product questions, meaning with words found all 6.
- **The search runs in the same transaction as every other query** (`forTenant`), with the company taken from the token, never from tool input. Passages of an enterprise company live in its own database.
- **The embeddings are made before the transaction opens**, so a database transaction never waits on the network.
- The embed script uses `WORKERS_AI_API_TOKEN`, not `CLOUDFLARE_API_TOKEN`, because `cf` would pick up that name and use the narrow token for deploys too.
- `compatibilityDate` is `2026-12-15`, the newest date the installed test runtime supports.

## Retrieval results

`evals/retrieval.json` has 12 questions: 6 per company, 5 answerable and 1 off-topic each.

| Run | Found in the top three | Abstained correctly | Products found |
| --- | --- | --- | --- |
| Real model (`bge-m3`, threshold 0.55) | 10 of 10 | 2 of 2 | 6 of 6 with words, 4 of 6 meaning alone |
| Test embedder (in `npm test`) | 10 of 10 | 2 of 2 | 6 of 6 |

`evals/baseline.json` holds both baselines, and a run that scores lower fails (`npm run eval:retrieval` exits with code 1, and `test/retrieval.spec.ts` fails). The check runs in `npm test` with the test embedder. I have not set up a hosted pipeline, because it would need a Neon test branch stored as a repository secret.

## Indexes and cost

- `EXPLAIN` on company A's 15 passages: the planner scans that company's rows and sorts them, in 0.28 ms. It does not use the HNSW index, which is correct at this size: a scan is exact, and walking an approximate index is slower. The index starts to matter at thousands of passages per company.
- **Workers AI cost:** `bge-m3` costs $0.012 per million input tokens (Cloudflare's model page). A passage is about 25 tokens, so 1,000 passages cost about $0.0003 to embed, and 1,000 questions of about 15 tokens cost about $0.0002. The free allowance is 10,000 neurons a day.
- **Storage:** a 1,024-number vector is 4 KB, so 1,000 passages are about 4 MB of vectors plus an HNSW index of similar order.

## Tests

`npm test` on the Neon `test` branch: 10 files, 114 tests passed. `test/retrieval.spec.ts` has the tenant-isolation tests: each company gets its own rule for the same question, a company with no documents abstains, one company's connection cannot read, write or point at another company's passages, and `add_policy_document` refuses a member. Because my connection to Neon was slow, I raised the test timeout to 180 seconds.

## How to run it

```
cd step-08-semantic-search-pgvector
npm install
npm run typecheck
npm test
npm run migrate:all
npm run embed -- --org <company id> --set standard
npm run eval:retrieval
npx cf deploy --secrets-file <file with BETTER_AUTH_SECRET>
```

Local values go in `.dev.vars`, which is not committed. A company on the enterprise tier needs `--var ENTERPRISE_DATABASE_URL` on `embed`.

## What I saw in Claude

Account A (shared tier, standard policies):

- "Can I give a 15% discount to a new customer?" gave `discounts.md` line 6 (a first order is limited to 5%), with lines 4 and 3 for the approval tiers.
- "What is our returns rule for opened items?" gave `returns.md` line 4 (14 days, store credit only).
- "Which courier do we use for shipping to Lahore?" abstained: the policies do not cover it, ask a manager.
- "Find me something to protect fragile items inside a parcel" found Bubble Wrap Roll, and "Do we sell anything in 5L size?" found Floor Cleaner 5L.

## What I saw in ChatGPT

Connected `learn-mcp-step-08` as a custom MCP server. Account B (enterprise tier, strict policies):

- "How big a discount can sales staff give without approval?" gave 5% (`discounts.md` line 3), where company A got 10%.
- "Can a new customer get a discount on their first order?" gave no (`discounts.md` line 6), and also cited `credit-terms.md` line 4.
- "Which courier do we use for shipping to Lahore?" abstained ("Not covered by policy").
- My first product question was answered from a web search instead of the tool, so I asked ChatGPT to use `find_products`, and it found Laminating Pouches (Rs. 720) from the company catalogue.

Screenshots: `claude.png`, `claude-1.png`, `chatgpt.png`, `chatgpt-1.png`, `chatgpt-2.png`.

## Practice

 1 A, 2 D, 3 B, 4 C, 5 B, 6 A, 7 D, 8 B, 9 C, 10 D, 11 D, 12 C, 13 C, 14 A, 15 A

Practice:

## Reflection

1. Learned: Search by meaning can stay inside one company: the same question gave Account A a 10% discount limit and Account B 5%, each with its source cited, and it says "not covered" when nothing fits.
2. Hard and solved: My Neon test connection was slow, so tests timed out, and I raised the timeout to 180 seconds. ChatGPT also answered from a web search instead of my tool, so I asked it to use find_products.
3. Next: I will read the pgvector and HNSW docs and run bigger searches myself, to see how the index and hybrid search behave at a larger size.
