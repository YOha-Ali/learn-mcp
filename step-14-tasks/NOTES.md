https://learn-mcp-step-14.yoha-ali.workers.dev/mcp

# Step 14: Tasks

The sales report can run as an MCP Task: the client gets a handle, reads progress and the report with `tasks/get`, confirms a report over more than one year through `input_required`, and can cancel. Clients without Tasks get a `run_id` and use `get_report_status`.

## Setup note

This step is in a second Cloudflare account, because my first account is at its limit of 10 D1 databases. It has its own Worker, D1, KV, queues, Workflow, Hyperdrive configs and Neon branch `step-14`. Migration 0016 adds columns and report states.

## Tests

`npm test`: 263 of 264 passed. The one failure was an outdated expectation in `reports.spec.ts`; after updating it, that test passed on its own.

## Client tests

Both clients used the fallback, not MCP Tasks, as far as the chat showed.

- Claude: the 2025 report showed 183 orders, 2,675 units and revenue 1,871,867.50, awaiting approval. For 2024 to 2025 it asked me to confirm in the chat before starting.
- ChatGPT: the same 2025 totals, run `a1b9a97b-3109-4d4f-9d4f-53ec664dff85`. For 2024 to 2025 it asked me to confirm before starting.
- Cancel and the Tasks confirmation form were covered by `test/tasks.spec.ts`, not tried in a client.

Client support matrix: https://modelcontextprotocol.io/extensions/client-matrix

## Screenshots

- Claude: claude.png, claude-1.png, claude-2.png
- ChatGPT: chatgpt.png, chatgpt-1.png, chatgpt-2.png, chatgpt-3.png

Tasks support as seen on 2026-12-26: neither Claude nor ChatGPT showed an MCP Task in my tests; both used the run_id or chat-confirmation fallback.

## Practice

Practice: 1B, 2D, 3A, 4B, 5C, 6A, 7D, 8C, 9D, 10A, 11D, 12C, 13C, 14B, 15B

## Reflection

- Learned: a Task gives the client a handle at once, so a long report can be followed, confirmed or cancelled, and a client without Tasks still needs a fallback.
- Hard: my first Cloudflare account was at its D1 limit, so I moved this step to a second account. The new address also would not open in my browser at first, and I kept trying until it connected.
- Next: on my own, I will test cancelling a running report in a client that supports Tasks.
