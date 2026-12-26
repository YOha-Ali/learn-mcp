import type { McpServer } from "@modelcontextprotocol/server";
import { registerAppResource, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import { WIDGET_HTML } from "./widgets.generated";

// The four screens (widgets) this server can put in the chat. Each is one
// self-contained HTML file built from widgets/src by `npm run build:widgets`.
// They are fixed screens: the model picks one by calling the tool that points
// to it, and the tool fills it with the signed-in company's data. The model
// never writes HTML (book lesson 20.10).
export const WIDGET_URIS = {
  ordersTable: "ui://stockroom/orders-table.html",
  salesChart: "ui://stockroom/sales-chart.html",
  orderForm: "ui://stockroom/order-form.html",
  taskStatus: "ui://stockroom/task-status.html",
} as const;

const WIDGETS = [
  { name: "Orders table", uri: WIDGET_URIS.ordersTable, html: WIDGET_HTML["orders-table"], description: "A table of the company's orders with a Next page button." },
  { name: "Sales chart", uri: WIDGET_URIS.salesChart, html: WIDGET_HTML["sales-chart"], description: "A bar chart of sales by month, product or customer." },
  { name: "Order form", uri: WIDGET_URIS.orderForm, html: WIDGET_HTML["order-form"], description: "A form to enter a new order for one of the company's customers." },
  { name: "Task status", uri: WIDGET_URIS.taskStatus, html: WIDGET_HTML["task-status"], description: "The progress of a sales report, then the report." },
] as const;

// No outside domain is declared: the widgets load nothing and call nothing but
// the host, so the sandbox's default (block everything else) stays in force.
const UI_META = { ui: { csp: {}, prefersBorder: true } };

// These resources hold no company data. They are the same bytes for everyone,
// so they are safe to cache. The data arrives later, in a tool result.
export function registerWidgetResources(server: McpServer) {
  for (const widget of WIDGETS) {
    registerAppResource(server, widget.name, widget.uri, { description: widget.description, _meta: UI_META }, async (uri) => ({
      contents: [{ uri: uri.href, mimeType: RESOURCE_MIME_TYPE, text: widget.html, _meta: UI_META }],
    }));
  }
}
