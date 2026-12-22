# Step 10: test the skills in Claude and ChatGPT

Do this after you deploy. Connect `https://learn-mcp-step-10.<your-subdomain>.workers.dev/mcp` as your custom connector (replace the step 9 one), sign in, and **choose your company** when asked. Start a **new chat** each time you change the server, because clients keep the old skill list.

Skills over MCP is a Beta extension. Check the [client support matrix](https://modelcontextprotocol.io/extensions/client-matrix) first. If a client does not load skills yet, that is not a failure: the tools still work there. Write the support status you found in `NOTES.md`.

## Prompts that should use each skill

| Say this | What should happen |
| --- | --- |
| `Prepare the monthly sales review for the latest month.` | The model loads `monthly-sales-review`, calls `get_company_settings`, then `get_sales_summary` and `list_orders`, shows the chart and the table, and writes a short summary |
| `How did we do against our sales targets?` | The model also loads `company-playbook` and compares the figures with the targets the admin wrote |
| `Who has to approve a discount of 15%?` | It answers from the company's sign-off steps, quoted as the company's text |

If the model never uses a skill, read the description lines of both skills (they are what the client lists) and the tool descriptions in `src/server.ts`.

## Check that the skill was really used

- [ ] The client asked you to approve the skill before it loaded it (the approval prompt names the skill and the server). Note what it looks like.
- [ ] The tool calls follow the skill's steps (settings first, then the summary, then the orders). Open the tool-call details in the chat.
- [ ] Change the playbook (see below), start a new chat and ask again: the client asks for approval again, because the skill's content changed.

## Set the company playbook (admin)

Sign in as the company's owner or admin and say:

`Update our company playbook: sales target "Reach 2,000,000 a month", product terms "Discounts above 10% need approval", sign-off steps "Orders over 500,000 need the owner".`

The model should call `update_company_playbook`. A **member** who tries the same must get a refusal (403).

## Tenant isolation (two companies)

- [ ] Sign in to a second company (a second account gets its own company) and ask `Show me the company playbook.` It must show "(not set)", never the first company's text.
- [ ] Set a different playbook there. Reconnect as the first company: its playbook is unchanged.
- [ ] Both companies see the same `monthly-sales-review` skill.

## Where a client does not support skills yet

Use the [MCP Inspector](https://modelcontextprotocol.io/docs/tools/inspector) against `/mcp` (sign in as a test user) and call `skills/list`, `skills/get` and `resources/read` yourself. You should see both skills, `cacheScope: "private"`, and a different digest for each company's playbook.

## Differences between clients

Write in `NOTES.md` anything that behaved differently in Claude and ChatGPT (whether the skill loaded, the approval prompt, what the model did).

## Screenshots for the submission

Save one screenshot of the `monthly-sales-review` skill in use and one of a company playbook in use in **Claude** as `claude.png`, and the same in **ChatGPT** as `chatgpt.png`, in this folder (or a note on client support if a client does not offer skills yet). Crop out anything private.
