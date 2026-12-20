# Step 9: test the widgets in Claude and ChatGPT

Do this after you deploy. Connect `https://learn-mcp-step-09.<your-subdomain>.workers.dev/mcp` as your custom connector (replace the step 8 one), sign in, and **choose your company** when asked. Start a **new chat** each time you change the server: clients keep the old screens.

## Prompts that should each show a different screen

| Say this | Tool the model should pick | Screen |
| --- | --- | --- |
| `Show me my company's latest orders.` | `list_orders` | Orders table |
| `Show orders for customer Karachi from March 2025.` | `list_orders` | Orders table, filtered |
| `How are my sales going month by month?` | `get_sales_summary` | Sales chart |
| `Which products sell best? Show me a chart.` | `get_sales_summary` | Sales chart |
| `I want to enter a new order.` | `open_order_form` | Order form |
| `What does our discount policy say?` | `search_sales_policy` | No screen: text with citations |
| `Create an order for <a customer's email>: 2 of <an exact product name>.` | `create_order` | No screen: text |

If the model picks the wrong screen, read the tool descriptions in `src/server.ts`: the model chooses a screen only through them.

## Checklist (do it once in Claude, once in ChatGPT)

**Rendering**
- [ ] The table, the chart and the form each appear in the chat, not as a link or empty box.
- [ ] Nothing is cut off: the table scrolls sideways if it is wide.
- [ ] The text answer is still there under or beside the screen.

**Theming**
- [ ] Switch the app to dark mode and back. Text stays readable and no white box appears.
- [ ] Fonts and colours look like the chat around the widget.

**Tool callbacks (the widget asks the server through the host)**
- [ ] Table: **Next page** adds more rows. After the last page the button disappears.
- [ ] Chart: **By product** and **By customer** change the chart.
- [ ] Form: choose a customer and a product, press **Create order**: you see "Order ... created". Click once only; check with `list orders` that exactly one order was made.
- [ ] Form: press **Create order** with no customer chosen. The form tells you, and nothing is created.

**Empty and error states**
- [ ] `Show orders for customer ZZZZ` shows "No orders match."
- [ ] `Show orders from 2025-05-01 to 2025-01-01`: the server refuses the dates. Note what the model does next.

**Tenant isolation**
- [ ] Sign in to a second company (or ask a classmate to). Its table, chart and form show only its own customers and orders.

**Differences between clients.** Write in `NOTES.md` anything that behaved differently in Claude and ChatGPT (size, theme, a button that did nothing, a screen that never appeared).

## Screenshots for the submission

Save one screenshot of a widget in **Claude** as `claude.png` and one in **ChatGPT** as `chatgpt.png` in this folder. Crop out anything private.
