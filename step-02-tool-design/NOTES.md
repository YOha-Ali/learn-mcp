https://learn-mcp-step-02.yoha.workers.dev/mcp

# Step 02: Designing Good Tools

Stockroom wants notes tools that a model calls correctly every time. This server saves short account notes (for example "called Ali at Karachi Foods, wants a price list on Friday") in Cloudflare Workers KV and exposes four tools over `/mcp`. It is the Step 01 server copied into this folder, with its own Worker (`learn-mcp-step-02`) and its own KV namespace, so the Step 01 server keeps running unchanged.

## The tools

| Tool | What it does | Annotations |
| --- | --- | --- |
| `list_notes` | Lists notes newest first, optionally only those whose account name contains some text | read-only |
| `get_note` | Returns the full text of one note by id | read-only |
| `create_note` | Saves a new note (account, text, type: call, meeting, email or other) and returns its id | writes, not destructive, not idempotent |
| `delete_note` | Permanently deletes one note by id | destructive, idempotent |

All four set `openWorldHint: false`, because they only touch this server's own KV data, and each has a short `title`.

## Design choices

- **One tool per action.** Four small tools, each with a description that says what it does and when to use it. `create_note` and `delete_note` also say when not to.
- **Tight inputs.** Every schema is a Zod object. `account` is 1 to 100 characters, `text` is 1 to 2000, `type` is a fixed list, `limit` is a whole number from 1 to 50, and note ids must look like `n_` followed by 8 hex characters.
- **Structured output.** Every tool returns a short text summary and `structuredContent`, and declares an `outputSchema`.
- **Recoverable errors.** A missing note returns an error result that says to call `list_notes`. Input that fails the schema comes back from the SDK as an error that names the field, for example: `Input validation error: Invalid arguments for tool create_note: account: Too small: expected string to have >=1 characters`.
- **No state in memory.** Notes live in KV under `note:<id>`. The list view reads only the KV metadata (account, type, preview, time), so listing needs one KV call. The server is created fresh for every request, as in Step 01.
- **A bad version for comparison.** `src/bad-design.ts` holds a deliberately bad `create_note` and is never registered on the server. `BAD-VS-GOOD.md` compares the two.

## Run, test and deploy

From `step-02-tool-design/` (Node.js 24 or later):

```powershell
npm install
npm run typecheck
npm test
npm run dev
npm run deploy
```

- `npm run dev` uses a local, simulated KV, not the real namespace.
- `npm test` runs 5 tests: 20 concurrent `create_note` calls stay separate, a missing note returns an error, the annotations are declared, invalid input is explained, and a deleted note is reported as gone.
- The KV namespace was made with `npx wrangler kv namespace create learn-mcp-step-02-notes`. Its binding was renamed from the suggested `learn_mcp_step_02_notes` to `NOTES`, and its id is in `wrangler.jsonc`.

## Live test: five prompts that name no tool

Run in one chat each in Claude (custom connector) and ChatGPT (custom MCP server). Screenshots: `claude.png` and `chatgpt.png`.

| Prompt | Claude | ChatGPT |
| --- | --- | --- |
| 1. Remember that Ali at Karachi Foods wants a price list by Friday. | `create_note` | Recorded the price-list request as a note |
| 2. What do I have written down about Karachi Foods? | `list_notes` | Listed the Karachi Foods notes |
| 3. Show me everything I noted about Ali's price list request. | `get_note` | Listed the Karachi Foods notes (no separate read) |
| 4. I also called Lahore Traders this morning, they were happy with the last delivery. | `create_note` | Saved a new note (a "Saved" card showing a phone call) |
| 5. Please get rid of the Lahore Traders note, it was a mistake. | `delete_note` | Deleted the note (a "Deleted" badge) |

- Both Claude and ChatGPT asked for permission at prompt 5.
- No prompt went to a wrong tool, and no prompt was left without a tool call.
- ChatGPT answered prompt 3 with a list and no `get_note`. This looks fine here, because the note was short and the list preview (up to 80 characters) already showed all of it. That is an observation, not a bug.
- For ChatGPT the exact tool names were not read, only the step labels and results shown in the chat.
- Each prompt was tried once, so this shows the tools worked in these runs, not that they always will.

## Known gaps

- If KV itself fails, the message the model gets was not tested.
- KV is eventually consistent. A note just saved may take a short while to show up in `list_notes` from another location.
- `list_notes` reads up to 1000 keys and filters in code. There is no paging, and the account filter matches part of a name, not the whole name.
- `delete_note` checks that the note exists and then deletes it as two steps, so it is not atomic.
- There is no auth, and the default CORS allows any origin. Fine for sample notes, not for private data.

## Files

- `src/index.ts`: the stateless handler for `/mcp`.
- `src/server.ts`: the four tools.
- `src/bad-design.ts`: the deliberately bad tool (not registered).
- `test/stateless.spec.ts`: the five tests.
- `wrangler.jsonc`: Worker name, compatibility date and the KV binding.
- `BAD-VS-GOOD.md`: the comparison of the bad and good designs.

## Reflection

I learned how well-written tool descriptions, schemas, and annotations (`readOnlyHint`, `destructiveHint`) help models pick the right tool naturally without naming it.
The tricky part was dealing with Cloudflare KV eventual consistency between writes and reads, plus managing free-tier usage limits across Claude and ChatGPT, which I solved by spacing out test prompts and isolating chats.
Next, I want to learn how to handle multi-user authentication, structured error handling, and richer MCP resources/prompts in real-world servers.

## Practice questions (not graded)

Practice: 1 B, 2 A, 3 C, 4 D, 5 A, 6 B, 7 D, 8 A, 9 C, 10 D
