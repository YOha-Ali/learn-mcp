import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

// Sends one JSON-RPC tools/call request to the Worker's /mcp endpoint.
async function callGreet(name: string, id: number) {
  const response = await exports.default.fetch(
    new Request("http://localhost/mcp", {
      method: "POST",
            headers: {
        Host: "localhost",
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        "MCP-Protocol-Version": "2025-11-25",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id,
        method: "tools/call",
        params: { name: "greet", arguments: { name } },
      }),
    }),
  );
    const body = await response.text();
  expect(response.status, body).toBe(200);

  // The handler may answer with plain JSON or with a server-sent event.
  const json = body.trimStart().startsWith("{")
    ? body
    : (body.split("\n").find((line) => line.startsWith("data:")) ?? "").slice(5);
  return JSON.parse(json);
}

describe("stateless /mcp", () => {
  it("keeps 20 concurrent greet calls separate", async () => {
    const names = Array.from({ length: 20 }, (_, i) => `Person${i}`);

    const replies = await Promise.all(
      names.map((name, i) => callGreet(name, i + 1)),
    );

    replies.forEach((reply, i) => {
      expect(reply.id).toBe(i + 1);
      const text = reply.result.content[0].text as string;
      expect(text).toContain(`Hello, ${names[i]}!`);
      // No other caller's name may leak into this reply.
      for (const other of names.filter((n) => n !== names[i])) {
        expect(text).not.toContain(`Hello, ${other}!`);
      }
    });
  });
});
