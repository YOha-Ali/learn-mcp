import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

// Called once per request by createMcpHandler. It builds a brand-new server
// and registers the tools every time, so nothing is shared between requests.
export function createServer() {
  const server = new McpServer({
    name: "learn-mcp-step-01",
    version: "1.0.0",
  });

  server.registerTool(
    "greet",
    {
      description: "Return a friendly greeting for the given name.",
      inputSchema: z.object({
        name: z.string().trim().min(1).max(100).describe("Who to greet"),
      }),
    },
    async ({ name }) => ({
      content: [{ type: "text", text: `Hello, ${name}! Welcome to Stockroom.` }],
    }),
  );

  server.registerTool(
    "get_time",
    {
      description:
        "Return the current date and time. Optionally pass an IANA timezone such as Asia/Karachi. Defaults to UTC.",
      inputSchema: z.object({
        timezone: z
          .string()
          .optional()
          .describe("IANA timezone name, e.g. Asia/Karachi"),
      }),
    },
    async ({ timezone }) => {
      const zone = timezone ?? "UTC";
      try {
        // Read the clock inside the handler so every call gets the real time.
        const now = new Date();
        const text = new Intl.DateTimeFormat("en-GB", {
          timeZone: zone,
          dateStyle: "full",
          timeStyle: "long",
        }).format(now);
        return {
          content: [{ type: "text", text: `${text} (${zone})` }],
        };
      } catch {
        return {
          content: [
            {
              type: "text",
              text: `Unknown timezone "${zone}". Use an IANA name such as Asia/Karachi or UTC.`,
            },
          ],
          isError: true,
        };
      }
    },
  );

  return server;
}
