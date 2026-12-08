import type { McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";

// A DELIBERATELY BAD version of create_note, kept only to compare with the
// real one in src/server.ts (see BAD-VS-GOOD.md). It is NOT registered by
// createServer(), so it never ships to the live server.
export function registerBadTool(server: McpServer) {
  server.registerTool(
    // Bad: a vague name that says nothing about notes or about saving.
    "handle",
    {
      // Bad: no description, so the model cannot tell when to use this tool.
      // Bad: loose schema. Nothing says what a, b or c mean, a "kind" is a free
      // string instead of an enum, c accepts anything, and there are no limits.
      // Bad: no annotations, so a host cannot tell what this tool changes.
      inputSchema: z.object({
        a: z.string(),
        b: z.string().optional(),
        c: z.any().optional(),
      }),
    },
    async ({ a, b, c }) => {
      const id = crypto.randomUUID();
      await env.NOTES.put(`note:${id}`, JSON.stringify({ a, b, c }));
      // Bad: no structured content, and a reply that says nothing useful.
      return { content: [{ type: "text" as const, text: "done" }] };
    },
  );
}
