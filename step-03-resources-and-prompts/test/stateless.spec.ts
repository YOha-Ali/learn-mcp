import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

// Sends one JSON-RPC request to the Worker's /mcp endpoint and returns the
// parsed reply as it is, including any JSON-RPC "error".
async function rpcRaw(method: string, params: Record<string, unknown>, id: number) {
  const response = await exports.default.fetch(
    new Request("http://localhost/mcp", {
      method: "POST",
      headers: {
        Host: "localhost",
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        "MCP-Protocol-Version": "2025-11-25",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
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

// Same, but the test fails right away if the reply is a JSON-RPC error.
async function rpc(method: string, params: Record<string, unknown>, id: number) {
  const parsed = await rpcRaw(method, params, id);
  expect(parsed.error, JSON.stringify(parsed.error)).toBeUndefined();
  return parsed;
}

const callTool = (name: string, args: Record<string, unknown>, id: number) =>
  rpc("tools/call", { name, arguments: args }, id);

describe("notes tools over /mcp", () => {
  it("keeps 20 concurrent create_note calls separate", async () => {
    const people = Array.from({ length: 20 }, (_, i) => ({
      account: `Acct-${i}-end`,
      text: `Follow up #${i}#`,
    }));

    const saved = await Promise.all(
      people.map((p, i) => callTool("create_note", p, i + 1)),
    );
    const ids: string[] = saved.map((reply) => reply.result.structuredContent.id);
    ids.forEach((id) => expect(id).toMatch(/^n_[0-9a-f]{8}$/));
    expect(new Set(ids).size).toBe(20);

    const fetched = await Promise.all(
      ids.map((id, i) => callTool("get_note", { id }, 100 + i)),
    );
    fetched.forEach((reply, i) => {
      expect(reply.result.structuredContent.account).toBe(`Acct-${i}-end`);
      expect(reply.result.structuredContent.text).toBe(`Follow up #${i}#`);
    });

    const listed = await callTool("list_notes", {}, 200);
    expect(listed.result.structuredContent.total).toBe(20);
    expect(listed.result.content[0].text).toContain("20 of 20");
  }, 30_000);

  it("reports a missing note without crashing", async () => {
    const reply = await callTool("get_note", { id: "n_00000000" }, 1);
    expect(reply.result.isError).toBe(true);
    expect(reply.result.content[0].text).toContain("list_notes");
  });

  it("declares annotations so hosts know which tools are safe", async () => {
    const listed = await rpc("tools/list", {}, 1);
    const tools = Object.fromEntries(
      listed.result.tools.map((t: { name: string }) => [t.name, t]),
    );

    expect(tools.list_notes.annotations.readOnlyHint).toBe(true);
    expect(tools.get_note.annotations.readOnlyHint).toBe(true);
    expect(tools.create_note.annotations.readOnlyHint).toBe(false);
    expect(tools.create_note.annotations.destructiveHint).toBe(false);
    expect(tools.delete_note.annotations.destructiveHint).toBe(true);
  });

  it("explains invalid input so the model can fix it", async () => {
    const bad = await rpcRaw(
      "tools/call",
      { name: "create_note", arguments: { account: "", text: "x" } },
      1,
    );
    // Shows what the SDK really sends back for input that fails the schema.
    console.log("INVALID INPUT REPLY:", JSON.stringify(bad));

    const message: string = bad.result?.content?.[0]?.text ?? bad.error?.message ?? "";
    // Either a tool error result or a protocol error is possible; the model
    // can only recover if the message names the field that is wrong.
    expect(bad.result?.isError ?? true).toBe(true);
    expect(message.toLowerCase()).toContain("account");
  });

  it("deletes a note, then reports it as gone", async () => {
    const created = await callTool("create_note", { account: "Acct-del", text: "temp" }, 1);
    const id: string = created.result.structuredContent.id;

    const deleted = await callTool("delete_note", { id }, 2);
    expect(deleted.result.structuredContent).toEqual({ id, deleted: true });

    const again = await callTool("get_note", { id }, 3);
    expect(again.result.isError).toBe(true);
    expect(again.result.content[0].text).toContain("list_notes");

    const deleteAgain = await callTool("delete_note", { id }, 4);
    expect(deleteAgain.result.isError).toBe(true);
    expect(deleteAgain.result.content[0].text).toContain("nothing was deleted");
  });
});
