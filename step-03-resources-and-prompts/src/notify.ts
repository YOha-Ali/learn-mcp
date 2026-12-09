import type { ServerNotifier } from "@modelcontextprotocol/server";

// The handler (made once in index.ts) owns the notifier, but the tools live in
// server.ts, which builds a new McpServer on every request. This tiny module
// is the bridge. It holds a reference to the notifier, not any notes data, so
// nothing about the notes is kept in memory between requests.
let notifier: ServerNotifier | undefined;

export function setNotifier(next: ServerNotifier) {
  notifier = next;
}

// Tells clients that hold a subscriptions/listen stream open on this handler
// that the list of note resources changed. With no stream open, nobody hears
// it, and clients simply read resources/list again later.
export function notesChanged() {
  notifier?.resourcesChanged();
}
