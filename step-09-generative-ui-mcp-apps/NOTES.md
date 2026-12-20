https://learn-mcp-step-09.yoha.workers.dev/mcp


## What this step builds

Step 09 adds generative UI with MCP Apps on top of step 08. Three React widgets are served as `ui://stockroom/*` resources and linked to tools:

| Tool | Widget | Shows |
|---|---|---|
| `list_orders` | OrdersTable | orders table with a "Next page" button |
| `get_sales_summary` | SalesChart | sales bars with By month / product / customer buttons |
| `open_order_form` (then `create_order`) | OrderForm | customer and product pickers, quantity, estimate, Create order |

The model decides which widget to show from the tool descriptions. Each widget is one self-contained HTML file (React + Vite single-file build) and calls back to existing tools only. Tools still return text, so clients without MCP Apps support still work.

## Checks

- `npm run typecheck`: passes.
- `npm test` on the Neon `test` branch: 11 test files, 146 tests, all passed.
- Deployed to `https://learn-mcp-step-09.yoha.workers.dev`. Only `BETTER_AUTH_SECRET` is a Worker secret; the Worker holds no database connection string.
- Company seeded with 183 orders.

## Client results

Claude:

- Table, chart and form all render inline in the chat.
- Form created an order (`WEB-…`, Karachi Foods, total 1,760) and "show my latest order" found it.
- Second account with its own company saw "No orders match." and none of the first company's 183 orders (`claude-isolation.png`).

ChatGPT:

- Table: renders inline (10 orders, newest first, "Next page" button). ChatGPT also wrote its own second table below the widget with the same orders, so the answer appears twice.
- Chart: the widget renders with the By month / By product / By customer buttons and 13 months of revenue. ChatGPT also drew its own bar chart plus a written summary below the widget.
- Form: renders. Pressing Create order with no customer shows the error "Choose a customer." A real order was created (WEB-MXVRFRXE-7E65F3, total 1,360.00) and the form showed a green success message and a "Create another order" button.
- Difference from Claude: the widgets look the same in both clients (light theme, same layout). Claude shows each widget in a card with a title bar and a "Custom" tag, ChatGPT in a plain panel labelled "Opened YOha MCP step-09". ChatGPT adds long text around the widget (extra tables, charts, key findings), Claude keeps its reply short.

Screenshots: `claude.png`, `chatgpt.png` (extra: `claude-isolation.png` and numbered ones).

## Practice

Practice: 1 A, 2 B, 3 C, 4 D, 5 A, 6 B, 7 D, 8 C, 9 B, 10 C, 11 D, 12 A, 13 D, 14 C, 15 A

## Reflection

1. I learned that an MCP tool can return a live widget (table, chart, form) inside the chat, and the model picks the right one from the tool descriptions.
2. Alhamdulillah, nothing was difficult in this step and everything came together smoothly.
3. I will remember to keep widgets small, render all text safely, and have the tools still return plain text so any client keeps working.

