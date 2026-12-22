https://learn-mcp-step-10.yoha.workers.dev/mcp

Practice: 1B, 2C, 3D, 4B, 5C, 6A, 7D, 8B, 9C, 10A, 11C, 12A, 13A, 14D, 15D

Defence video: https://drive.google.com/file/d/1EM5TfkedZoPxFjXq3cC4QiPhM-McAjGm/view?usp=sharing

## What I built

Step 10 adds Skills over MCP to the step 9 server. The server now serves two skills as `skill://` resources:

- `monthly-sales-review` is the same text for every company. It tells the model how to prepare a monthly review: read the company settings first, then `get_sales_summary` (by month, product and customer for the chosen month), then `list_orders`, show the chart and the table, and write a short summary. It names only read tools that work for the signed-in company and holds no company data.
- `company-playbook` is built on every request for the signed-in company from a new table, `app.company_playbook` (migration `0013`, row-level security, forced). It holds the company's sales targets, product terms and sign-off steps.
- `update_company_playbook` is a new admin-only tool that writes the playbook. It takes no company or user as input, and each field is at most 1,000 characters.

## Choices I made

- The playbook text is written by people at the company, so it is data, not instructions. It goes into a fixed template as a JSON string (quotes and line breaks escaped), under a heading that says it is data. It can't add headings, front matter or instructions. The skill's name and description never contain company text.
- Every skill answer is `cacheScope: "private"` with `ttlMs: 0`, so no shared cache can give one company's playbook to another. The digest of the playbook changes whenever its text changes, so a client asks for approval again.
- I used the SDK's `SkillsExtension` (`@modelcontextprotocol/server/ext/skills`) and wrote only the skill source, built inside the per-request server so it is scoped to the caller's company. The company comes from the verified token, never from tool input.
- I moved the steps that span several tools into the skill. Tool descriptions keep what each tool does and the rules that must hold on every call (`get_company_settings` now says its currency applies to every amount; `get_sales_summary` points to the review skill).
- Only `BETTER_AUTH_SECRET` is a Worker secret. I deploy with a separate `.dev.vars.deploy` file so the database URLs and passwords never reach the Worker.

## How to run it

```
npm ci
npm run typecheck
npm test                      # uses the Neon "test" branch (it wipes it)
npm run migrate:all           # applies 0013 to the step 10 branch and the enterprise database
npm run deploy -- --secrets-file .dev.vars.deploy
```

Sign in at `/sign-in`, create an account, get the company id with `cf d1 query <db-id> --sql "SELECT id, name FROM organization"`, then `npm run seed:company -- --org <id>`.

## Tests

- 12 test files, 166 tests pass (the 20 new ones are in `test/skills.spec.ts`). They check listing, `skills/get`, `resources/read`, that company B never sees company A's playbook, that only an admin can write it, that company text stays quoted data, the length limits, and the private cache scope. I also broke the code on purpose three ways (public cache, raw text, wrong company) and the tests caught each one.
- Screenshot of the skills tests: `skills-tests.png`.

## Client support status

- **Claude (free plan):** tools and widgets work (`claude.png` and the other Claude screenshots). The skills were not loaded: in new chats it did not know the playbook (200,000 target, 10% discount rule, owner sign-off over 50,000), which only the skill carries. Skills over MCP is a Beta extension and Anthropic's rollout covers paid plans first, so I think my free plan doesn't have it yet. The rest of the server works.
- **ChatGPT:** tools and widgets work (`chatgpt.png`). Skills were not loaded either: in new chats it found no target and no approval rule. The client matrix lists ChatGPT's support as partial.
- **MCP Inspector:** it could not connect ("does not support dynamic client registration"). This server signs clients in with client ID metadata documents (CIMD), which Claude and ChatGPT use, not dynamic registration. So I used the server's own tests as the proof that the skills are served correctly.

## Differences between clients

- Widgets look the same in Claude and ChatGPT. Claude shows each in a card with a title bar and a "Custom" tag; ChatGPT shows them in a plain panel.
- For a monthly review ChatGPT wrote its own long report, with extra charts and tables, instead of the short summary the skill asks for, which is more evidence it did not load the skill. Claude followed the order of the review steps (settings, then summaries, then orders), though that could also come from the tool descriptions.

## Screenshots

`claude.png`, `claude-1.png` to `claude-3.png`, `chatgpt.png`, `chatgpt-1.png`, `chatgpt-2.png`, `skills-tests.png`.

## Reflection

1. I learned that an MCP server can ship the know-how with its tools as skills, and that a company's own text must be treated as quoted data, never as instructions, and its skill must be cached privately so one company never sees another's.
2. The hard part was that neither Claude (free plan) nor ChatGPT loaded the skills, and the Inspector could not connect because this server uses client ID metadata instead of dynamic registration; I found out with a fresh chat per test and used the server's own 20 skills tests as proof, then wrote the support status in these notes.
3. Next I will try Skills over MCP on a plan or client that supports it, and learn how to point the Inspector at a server that signs clients in with CIMD.
