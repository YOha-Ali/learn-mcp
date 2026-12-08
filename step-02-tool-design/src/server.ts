import { McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";

// Notes live in Workers KV (the NOTES binding), never in Worker memory.
// Each note is stored under "note:<id>". The list view reads only the KV
// metadata (account, type, preview, time), so listing needs one KV call.
const NOTE_PREFIX = "note:";

type Note = {
  id: string;
  account: string;
  type: string;
  text: string;
  createdAt: string;
};

type NoteMeta = {
  account: string;
  type: string;
  preview: string;
  createdAt: string;
};

const noteId = z
  .string()
  .regex(/^n_[0-9a-f]{8}$/, "A note id looks like n_1a2b3c4d")
  .describe("The note id, as returned by list_notes or create_note, e.g. n_1a2b3c4d");

// An error the model can read and act on (no throwing).
function reply(text: string, isError?: boolean) {
  return { content: [{ type: "text" as const, text }], isError };
}

// A success: a short text summary plus machine-readable structured content.
function ok(text: string, structuredContent: Record<string, unknown>) {
  return { content: [{ type: "text" as const, text }], structuredContent };
}

// Shapes of the structured content each tool returns (also sent to clients
// as the tool's outputSchema).
const noteSummary = z.object({
  id: z.string(),
  account: z.string(),
  type: z.string(),
  preview: z.string(),
  createdAt: z.string(),
});
const fullNote = z.object({
  id: z.string(),
  account: z.string(),
  type: z.string(),
  text: z.string(),
  createdAt: z.string(),
});

// Called once per request by createMcpHandler: a new server every time.
export function createServer() {
  const server = new McpServer({
    name: "learn-mcp-step-02",
    version: "1.0.0",
  });

  server.registerTool(
    "list_notes",
    {
      annotations: { title: "List notes", readOnlyHint: true, openWorldHint: false },
      outputSchema: z.object({ total: z.number().int(), notes: z.array(noteSummary) }),
      description:
        "List the saved account notes, newest first. Use this to find notes about a customer, or to see what exists before reading or deleting one. Returns each note's id, account, type, time saved and a short preview. Optionally narrow the list to one customer.",
      inputSchema: z.object({
        account: z
          .string()
          .trim()
          .min(1)
          .max(100)
          .optional()
          .describe("Only list notes whose account name contains this text, e.g. Karachi Foods"),
        limit: z
          .number()
          .int()
          .min(1)
          .max(50)
          .default(20)
          .describe("Maximum number of notes to return, 1 to 50"),
      }),
    },
    async ({ account, limit }) => {
      const listed = await env.NOTES.list<NoteMeta>({ prefix: NOTE_PREFIX, limit: 1000 });
      const wanted = account?.toLowerCase();

      const rows: Array<NoteMeta & { id: string }> = [];
      for (const key of listed.keys) {
        const meta = key.metadata;
        if (!meta) continue;
        if (wanted && !meta.account.toLowerCase().includes(wanted)) continue;
        rows.push({ id: key.name.slice(NOTE_PREFIX.length), ...meta });
      }
      rows.sort((a, b) => b.createdAt.localeCompare(a.createdAt));

      if (rows.length === 0) {
        return ok(account ? `No notes found for "${account}".` : "No notes saved yet.", {
          total: 0,
          notes: [],
        });
      }
      const shown = rows.slice(0, limit);
      const lines = shown.map(
        (n) => `${n.id} | ${n.account} | ${n.type} | ${n.createdAt} | ${n.preview}`,
      );
      return ok(`${shown.length} of ${rows.length} note(s), newest first:\n${lines.join("\n")}`, {
        total: rows.length,
        notes: shown,
      });
    },
  );

  server.registerTool(
    "get_note",
    {
      annotations: { title: "Read a note", readOnlyHint: true, openWorldHint: false },
      outputSchema: fullNote,
      description:
        "Read the full text of one note by its id. Use this after list_notes or create_note when you need the whole note, not just the preview.",
      inputSchema: z.object({ id: noteId }),
    },
    async ({ id }) => {
      const note = await env.NOTES.get<Note>(NOTE_PREFIX + id, "json");
      if (!note) {
        return reply(`No note with id ${id}. Use list_notes to see the ids that exist.`, true);
      }
      return ok(
        `Note ${note.id}\nAccount: ${note.account}\nType: ${note.type}\nSaved: ${note.createdAt}\n\n${note.text}`,
        note,
      );
    },
  );

  server.registerTool(
    "create_note",
    {
      annotations: {
        title: "Save a note",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
      outputSchema: z.object({
        id: z.string(),
        account: z.string(),
        type: z.string(),
        createdAt: z.string(),
      }),
      description:
        "Save a new note about a customer account, such as a call, a meeting or a follow-up. Use this when the user asks to remember, record or log something about a customer. It always creates a new note and never changes an existing one.",
      inputSchema: z.object({
        account: z
          .string()
          .trim()
          .min(1)
          .max(100)
          .describe("The customer account the note is about, e.g. Karachi Foods"),
        text: z
          .string()
          .trim()
          .min(1)
          .max(2000)
          .describe("What to remember, e.g. Ali wants a price list on Friday"),
        type: z
          .enum(["call", "meeting", "email", "other"])
          .default("other")
          .describe("What kind of contact this note records"),
      }),
    },
    async ({ account, text, type }) => {
      const id = `n_${crypto.randomUUID().slice(0, 8)}`;
      const createdAt = new Date().toISOString();
      const note: Note = { id, account, type, text, createdAt };
      await env.NOTES.put(NOTE_PREFIX + id, JSON.stringify(note), {
        metadata: { account, type, preview: text.slice(0, 80), createdAt } satisfies NoteMeta,
      });
      return ok(`Saved note ${id} for ${account}.`, { id, account, type, createdAt });
    },
  );

  server.registerTool(
    "delete_note",
    {
      annotations: {
        title: "Delete a note",
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
      outputSchema: z.object({ id: z.string(), deleted: z.literal(true) }),
      description:
        "Permanently delete one note by its id. Use this only when the user clearly asks to delete or remove that note. If you do not have the id, call list_notes first.",
      inputSchema: z.object({ id: noteId }),
    },
    async ({ id }) => {
      const existing = await env.NOTES.get(NOTE_PREFIX + id);
      if (existing === null) {
        return reply(`No note with id ${id}, so nothing was deleted. Use list_notes to see the ids that exist.`, true);
      }
      await env.NOTES.delete(NOTE_PREFIX + id);
      return ok(`Deleted note ${id}.`, { id, deleted: true });
    },
  );

  return server;
}
