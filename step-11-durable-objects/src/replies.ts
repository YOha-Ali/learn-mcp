// The shapes every tool answers with.

// An error the model can read and act on (no throwing).
export function reply(text: string, isError?: boolean) {
  return { content: [{ type: "text" as const, text }], isError };
}

// A success: a short text summary plus machine-readable structured content.
export function ok(text: string, structuredContent: Record<string, unknown>) {
  return { content: [{ type: "text" as const, text }], structuredContent };
}

// The database could not be reached or a query failed. The model gets a plain
// message; the details go to the Worker's log, not to the model.
export function unavailable(error: unknown) {
  console.error("database error:", error instanceof Error ? error.message : String(error));
  return reply("The sales database could not be reached just now. Try again in a moment.", true);
}
