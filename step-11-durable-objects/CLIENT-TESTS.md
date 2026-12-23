# Step 11: test the draft order and the rate limit in Claude and ChatGPT

Do this after you deploy. Connect `https://learn-mcp-step-11.<your-subdomain>.workers.dev/mcp` as your custom connector (replace the step 10 one), sign in, and **choose your company** when asked. Start a **new chat** for each test.

## 1. Build a draft over several messages

Send these as separate messages in the same chat:

1. `Start an order for orders@karachifoods.example with 2 A4 Paper Ream.`
2. `Add 3 Notebook A5.`
3. `Actually make that 4 A4 Paper Ream in total: add 2 more.`
4. `Show me the draft.`
5. `Submit it.`

What should happen:

- [ ] Each message calls `add_to_draft` (messages 1 to 3), `view_draft` (4) and `submit_draft` (5). Open the tool-call details to see them.
- [ ] After message 3 the draft shows **4** A4 Paper Ream (the quantities were added), not 2 and not a second line.
- [ ] `view_draft` shows today's list price for each product and an estimated total.
- [ ] `submit_draft` answers with an order reference that starts with `DRAFT-`. Ask `Show me my latest order.` and `list_orders` shows it.
- [ ] Ask `Show me the draft.` again: it says there is none.

Then try the same chat after you close it and open it again, or on your phone: a draft you did not submit is still there, because it lives in your Durable Object, not in the chat.

## 2. Hit the rate limit

Ask: `Clear my draft order 25 times, one call after another.` (Claude may run the calls one after another while the limit refills, so ask for more calls than the limit if you need to.)

- [ ] After 20 calls in a minute, the next one answers `Rate limit: at most 20 changes per minute per person`, says how many seconds to wait, and **nothing is changed**.
- [ ] The model tells you to wait and tries again after that time, or stops and explains.
- [ ] Ask `Show me the draft.` while limited: reading still works.

The tests prove the limit with truly simultaneous calls (`test/user-state.spec.ts`). A chat client usually sends calls one after another, so the exact number you see can differ.

## 3. Tenant isolation (two companies)

- [ ] Sign in to a second company (a second account gets its own company) and ask `Show me the draft.` It must say there is none, never the first company's draft.
- [ ] Build a different draft there, reconnect as the first company: its draft is unchanged.

## Differences between clients

Write in `NOTES.md` anything that behaved differently in Claude and ChatGPT (did it keep the draft between messages, how it handled the rate-limit error, whether it ran calls in parallel).

## Screenshots for the submission

Save one screenshot of a draft order built over several messages and submitted, with the rate-limit error, in **Claude** as `claude.png`, and the same in **ChatGPT** as `chatgpt.png`, in this folder (add more files if you need them, and crop out your email and anything private). Name the first one `claude.png`, not `claude-1.png`.
