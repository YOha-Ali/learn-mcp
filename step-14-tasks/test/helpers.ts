import { createMcpHandler } from "agents/mcp/server";
import { expect } from "vitest";
import { createServer } from "../src/server";

// The same handler the Worker uses, called with the auth info the Worker
// would attach after verifying a token. This lets the tests act as any user
// and company without going through sign-in.
const handler = createMcpHandler(createServer);

export type Who = { userId: string; orgId: string; role: string; tier?: "shared" | "enterprise"; database?: string };

export const aliceInAcme: Who = { userId: "user_alice", orgId: "org_acme", role: "member" };
export const bobInAcme: Who = { userId: "user_bob", orgId: "org_acme", role: "member" };
export const aliceInOther: Who = { userId: "user_alice", orgId: "org_other", role: "member" };
export const adminInAcme: Who = { userId: "user_admin", orgId: "org_acme", role: "admin" };

export async function rpcRaw(
  who: Who,
  method: string,
  params: Record<string, unknown>,
  id = 1,
  protocolVersion = "2025-11-25",
  // What the client says it can do, on 2026-07-28 requests.
  capabilities: Record<string, unknown> = { extensions: { "io.modelcontextprotocol/skills": {} } },
) {
  // From protocol 2026-07-28 on, every request carries its own envelope (the
  // protocol version and the client's capabilities) and names its method in a header.
  const modern = protocolVersion >= "2026-07-28";
  const meta = {
    "io.modelcontextprotocol/protocolVersion": protocolVersion,
    "io.modelcontextprotocol/clientInfo": { name: "test-client", version: "1.0.0" },
    "io.modelcontextprotocol/clientCapabilities": capabilities,
  };
  const response = await handler.fetch(
    new Request("http://localhost/mcp", {
      method: "POST",
      headers: {
        ...(modern ? { "Mcp-Method": method } : {}),
        // tools/call names its tool in a header, the task methods their task id.
        ...(modern && (params.name ?? params.taskId) ? { "Mcp-Name": String(params.name ?? params.taskId) } : {}),
        // The MCP handler refuses a request that has no Host header.
        Host: "localhost",
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        "MCP-Protocol-Version": protocolVersion,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id,
        method,
        params: modern ? { ...params, _meta: meta } : params,
      }),
    }),
    {
      authInfo: {
        token: "test",
        clientId: "test-client",
        scopes: [],
        extra: { ...who },
      },
    },
  );
  const body = await response.text();
  expect(response.status, body).toBe(200);
  const json = body.trimStart().startsWith("{")
    ? body
    : (body.split("\n").find((line) => line.startsWith("data:")) ?? "").slice(5);
  return JSON.parse(json);
}

export async function rpc(
  who: Who,
  method: string,
  params: Record<string, unknown>,
  id = 1,
  protocolVersion = "2025-11-25",
) {
  const parsed = await rpcRaw(who, method, params, id, protocolVersion);
  expect(parsed.error, JSON.stringify(parsed.error)).toBeUndefined();
  return parsed;
}

export const callTool = (who: Who, name: string, args: Record<string, unknown>, id = 1) =>
  rpc(who, "tools/call", { name, arguments: args }, id);
