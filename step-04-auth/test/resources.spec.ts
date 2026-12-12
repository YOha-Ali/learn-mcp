import { describe, expect, it } from "vitest";
import { aliceInAcme, callTool, rpc, rpcRaw } from "./helpers";

type ListedResource = { uri: string; name: string };

describe("notes as resources and one prompt", () => {
  it("creates a note, lists it as a resource and reads it back", async () => {
    const created = await callTool(
      aliceInAcme,
      "create_note",
      { account: "Acct-res", text: "Ali wants a price list on Friday", type: "call" },
      1,
    );
    const id: string = created.result.structuredContent.id;

    const listed = await rpc(aliceInAcme, "resources/list", {}, 2);
    const uris = (listed.result.resources as ListedResource[]).map((r) => r.uri);
    expect(uris).toContain(`note://${id}`);

    const read = await rpc(aliceInAcme, "resources/read", { uri: `note://${id}` }, 3);
    expect(read.result.contents[0].uri).toBe(`note://${id}`);
    expect(read.result.contents[0].text).toContain("Ali wants a price list on Friday");
  }, 30_000);

  it("offers the note://{id} resource template", async () => {
    const templates = await rpc(aliceInAcme, "resources/templates/list", {}, 1);
    const found = (templates.result.resourceTemplates as { uriTemplate: string }[]).map(
      (t) => t.uriTemplate,
    );
    expect(found).toContain("note://{id}");
  });

  it("answers a missing or malformed note the same way", async () => {
    const missing = await rpcRaw(aliceInAcme, "resources/read", { uri: "note://n_00000000" }, 1);
    expect(missing.error).toBeDefined();
    const malformed = await rpcRaw(aliceInAcme, "resources/read", { uri: "note://not-an-id" }, 2);
    expect(malformed.error).toBeDefined();
  });

  it("removes a deleted note from the resource list", async () => {
    const created = await callTool(aliceInAcme, "create_note", { account: "Acct-gone", text: "temp" }, 1);
    const id: string = created.result.structuredContent.id;
    await callTool(aliceInAcme, "delete_note", { id }, 2);

    const listed = await rpc(aliceInAcme, "resources/list", {}, 3);
    const uris = (listed.result.resources as ListedResource[]).map((r) => r.uri);
    expect(uris).not.toContain(`note://${id}`);
  });

  it("lists the summarize_notes prompt with an optional tag", async () => {
    const prompts = await rpc(aliceInAcme, "prompts/list", {}, 1);
    const prompt = (
      prompts.result.prompts as { name: string; arguments?: { name: string; required?: boolean }[] }[]
    ).find((p) => p.name === "summarize_notes");
    expect(prompt).toBeDefined();
    const tag = prompt?.arguments?.find((a) => a.name === "tag");
    expect(tag).toBeDefined();
    expect(tag?.required ?? false).toBe(false);
  });

  it("builds the prompt messages with a tag, without one, and with an empty one", async () => {
    const all = await rpc(aliceInAcme, "prompts/get", { name: "summarize_notes", arguments: {} }, 1);
    expect(all.result.messages[0].content.text).toContain("list_notes");

    const calls = await rpc(aliceInAcme, "prompts/get", { name: "summarize_notes", arguments: { tag: "call" } }, 2);
    expect(calls.result.messages[0].content.text).toContain('type "call"');

    const blank = await rpc(aliceInAcme, "prompts/get", { name: "summarize_notes", arguments: { tag: "" } }, 3);
    expect(blank.result.messages[0].content.text).toContain("all saved notes");
  });
});
