import { useEffect, useState } from "react";
import { useApp, useHostStyles } from "@modelcontextprotocol/ext-apps/react";
import type { App, McpUiHostContext } from "@modelcontextprotocol/ext-apps/react";

// What a tool call gave the widget: the structured data, a text summary and
// whether the server called it an error.
export type ToolResult<O> = { data: O | null; text: string; isError: boolean };

type Content = Array<{ type: string; text?: string }> | undefined;
const firstText = (content: Content) => content?.find((c) => c.type === "text")?.text ?? "";

// Connects the widget to the host with the standard MCP Apps APIs only, applies
// the host's theme, and keeps the tool's input and result in React state.
// The handlers are set in onAppCreated, which runs before the connection opens,
// so the first result is never missed.
export function useWidget<I, O>(name: string) {
  const [input, setInput] = useState<I | null>(null);
  const [result, setResult] = useState<ToolResult<O> | null>(null);
  const [context, setContext] = useState<McpUiHostContext | undefined>(undefined);

  const { app, isConnected, error } = useApp({
    appInfo: { name, version: "1.0.0" },
    capabilities: {},
    autoResize: true,
    onAppCreated: (created) => {
      created.ontoolinput = (params) => setInput((params.arguments ?? {}) as I);
      created.ontoolresult = (params) =>
        setResult({
          data: (params.structuredContent ?? null) as O | null,
          text: firstText(params.content as Content),
          isError: params.isError === true,
        });
      created.onhostcontextchanged = (params) => setContext((previous) => ({ ...previous, ...params }));
    },
  });

  useEffect(() => {
    if (app && isConnected) setContext(app.getHostContext());
  }, [app, isConnected]);

  // Theme, colours and fonts from the host, so the widget matches the chat.
  useHostStyles(app, context);

  return { app, isConnected, error, input, result, context };
}

export type CallOutcome<O> = { ok: true; data: O; text: string } | { ok: false; message: string };

// A tool call from inside the widget. It goes to the host, which sends it to the
// server as the signed-in person, so the server checks the company and role on
// it exactly as it does for a call the model makes. The widget holds no token.
export async function callTool<O>(app: App, name: string, args: Record<string, unknown>): Promise<CallOutcome<O>> {
  try {
    const response = await app.callServerTool({ name, arguments: args });
    const text = firstText(response.content as Content);
    if (response.isError) return { ok: false, message: text || "The server could not do that." };
    return { ok: true, data: (response.structuredContent ?? {}) as O, text };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : "The call failed. Try again." };
  }
}
