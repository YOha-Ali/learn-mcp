https://learn-mcp-step-13.yoha.workers.dev/mcp

# Step 13: Cloudflare Workflows

The sales report runs as a Workflow: it reads the year's orders in pages, saves the report, waits up to 24 hours for an admin or owner to approve it, then publishes it.

## Setup note

This step has its own Worker, D1, KV, queues and Workflow. It does not have its own Neon branch or Hyperdrive: my Cloudflare account is at its limit of 10 Hyperdrive configs, so it reuses step 11's two configs. Migration 0015 only adds a table.

## Client tests (2025 report)

Both clients showed 183 orders, 2,675 units and revenue 1,871,867.50, first awaiting approval, then published.

- Claude run: `50e7350d-19e0-4837-98d0-cc20d126d676` (claude.png, claude-1.png)
- ChatGPT run: `b326b288-a314-462b-b8ff-9a0ac55ef8c1` (chatgpt.png to chatgpt-4.png)
- `cf workflows instances list` shows both runs as `complete`.

## Practice

Practice: 1C, 2B, 3A, 4D, 5B, 6B, 7A, 8C, 9D, 10C, 11C, 12A, 13D, 14B, 15D

## Reflection

- Learned: a Workflow saves each step's result and can wait for a person's approval before it continues.
- Hard: nothing felt difficult, Alhamdulillah. The tests stopped when my laptop went to sleep; pressing Enter got them going again.
- Next: on my own, I will try a Workflow that uses a durable sleep to send a reminder before the approval time runs out.
