import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

// Same helper as stateless.spec.ts: one JSON-RPC request to /mcp, parsed.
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
  const json = body.trimStart().startsWith("{")
    ? body
    : (body.split("\n").find((line) => line.startsWith("data:")) ?? "").slice(5);
  return JSON.parse(json);
}

async function rpc(method: string, params: Record<string, unknown>, id: number) {
  const parsed = await rpcRaw(method, params, id);
  expect(parsed.error, JSON.stringify(parsed.error)).toBeUndefined();
  return parsed;
}

const callTool = (name: string, args: Record<string, unknown>, id: number) =>
  rpc("tools/call", { name, arguments: args }, id);

type ListedResource = { uri: string; name: string };

describe("notes as resources and one prompt over /mcp", () => {
  it("creates a note, lists it as a resource and reads it back", async () => {
    const created = await callTool(
      "create_note",
      { account: "Acct-res", text: "Ali wants a price list on Friday", type: "call" },
      1,
    );
    const id: string = created.result.structuredContent.id;

    const listed = await rpc("resources/list", {}, 2);
    const uris = (listed.result.resources as ListedResource[]).map((r) => r.uri);
    expect(uris).toContain(`note://${id}`);

    const read = await rpc("resources/read", { uri: `note://${id}` }, 3);
    expect(read.result.contents[0].uri).toBe(`note://${id}`);
    expect(read.result.contents[0].text).toContain("Ali wants a price list on Friday");
    expect(read.result.contents[0].text).toContain("Acct-res");
  }, 30_000);

  it("offers the note://{id} resource template", async () => {
    const templates = await rpc("resources/templates/list", {}, 1);
    const found = (templates.result.resourceTemplates as { uriTemplate: string }[]).map(
      (t) => t.uriTemplate,
    );
    expect(found).toContain("note://{id}");
  });

  it("answers a missing or malformed note the same way", async () => {
    const missing = await rpcRaw("resources/read", { uri: "note://n_00000000" }, 1);
    expect(missing.error).toBeDefined();
    const malformed = await rpcRaw("resources/read", { uri: "note://not-an-id" }, 2);
    expect(malformed.error).toBeDefined();
  });

  it("removes a deleted note from the resource list", async () => {
    const created = await callTool("create_note", { account: "Acct-gone", text: "temp" }, 1);
    const id: string = created.result.structuredContent.id;
    await callTool("delete_note", { id }, 2);

    const listed = await rpc("resources/list", {}, 3);
    const uris = (listed.result.resources as ListedResource[]).map((r) => r.uri);
    expect(uris).not.toContain(`note://${id}`);
  });

  it("lists the summarize_notes prompt with an optional tag", async () => {
    const prompts = await rpc("prompts/list", {}, 1);
    const prompt = (
      prompts.result.prompts as { name: string; arguments?: { name: string; required?: boolean }[] }[]
    ).find((p) => p.name === "summarize_notes");
    expect(prompt).toBeDefined();
    const tag = prompt?.arguments?.find((a) => a.name === "tag");
    expect(tag).toBeDefined();
    expect(tag?.required ?? false).toBe(false);
  });

  it("builds the prompt messages, with and without a tag", async () => {
    const all = await rpc("prompts/get", { name: "summarize_notes", arguments: {} }, 1);
    expect(all.result.messages[0].content.text).toContain("list_notes");

    const calls = await rpc("prompts/get", { name: "summarize_notes", arguments: { tag: "call" } }, 2);
    expect(calls.result.messages[0].content.text).toContain('type "call"');

    // Claude's form sends an empty string when the Tag field is left blank.
    const blank = await rpc("prompts/get", { name: "summarize_notes", arguments: { tag: "" } }, 3);
    expect(blank.result.messages[0].content.text).toContain("all saved notes");
  });
});
