import { describe, expect, it } from "vitest";
import { aliceInAcme, callTool, rpc, rpcRaw } from "./helpers";

describe("notes tools", () => {
  it("keeps 20 concurrent create_note calls separate", async () => {
    const people = Array.from({ length: 20 }, (_, i) => ({
      account: `Acct-${i}-end`,
      text: `Follow up #${i}#`,
    }));

    const saved = await Promise.all(people.map((p, i) => callTool(aliceInAcme, "create_note", p, i + 1)));
    const ids: string[] = saved.map((reply) => reply.result.structuredContent.id);
    ids.forEach((id) => expect(id).toMatch(/^n_[0-9a-f]{8}$/));
    expect(new Set(ids).size).toBe(20);

    const fetched = await Promise.all(
      ids.map((id, i) => callTool(aliceInAcme, "get_note", { id }, 100 + i)),
    );
    fetched.forEach((reply, i) => {
      expect(reply.result.structuredContent.account).toBe(`Acct-${i}-end`);
      expect(reply.result.structuredContent.text).toBe(`Follow up #${i}#`);
    });

    const listed = await callTool(aliceInAcme, "list_notes", {}, 200);
    expect(listed.result.structuredContent.total).toBe(20);
    expect(listed.result.content[0].text).toContain("20 of 20");
  }, 30_000);

  it("reports a missing note without crashing", async () => {
    const reply = await callTool(aliceInAcme, "get_note", { id: "n_00000000" }, 1);
    expect(reply.result.isError).toBe(true);
    expect(reply.result.content[0].text).toContain("list_notes");
  });

  it("declares annotations so hosts know which tools are safe", async () => {
    const listed = await rpc(aliceInAcme, "tools/list", {}, 1);
    const tools = Object.fromEntries(
      listed.result.tools.map((t: { name: string }) => [t.name, t]),
    );

    expect(tools.list_notes.annotations.readOnlyHint).toBe(true);
    expect(tools.get_note.annotations.readOnlyHint).toBe(true);
    expect(tools.create_note.annotations.readOnlyHint).toBe(false);
    expect(tools.create_note.annotations.destructiveHint).toBe(false);
    expect(tools.delete_note.annotations.destructiveHint).toBe(true);
    expect(tools.list_company_members.annotations.readOnlyHint).toBe(true);
  });

  it("explains invalid input so the model can fix it", async () => {
    const bad = await rpcRaw(
      aliceInAcme,
      "tools/call",
      { name: "create_note", arguments: { account: "", text: "x" } },
      1,
    );
    const message: string = bad.result?.content?.[0]?.text ?? bad.error?.message ?? "";
    expect(bad.result?.isError ?? true).toBe(true);
    expect(message.toLowerCase()).toContain("account");
  });

  it("deletes a note, then reports it as gone", async () => {
    const created = await callTool(aliceInAcme, "create_note", { account: "Acct-del", text: "temp" }, 1);
    const id: string = created.result.structuredContent.id;

    const deleted = await callTool(aliceInAcme, "delete_note", { id }, 2);
    expect(deleted.result.structuredContent).toEqual({ id, deleted: true });

    const again = await callTool(aliceInAcme, "get_note", { id }, 3);
    expect(again.result.isError).toBe(true);

    const deleteAgain = await callTool(aliceInAcme, "delete_note", { id }, 4);
    expect(deleteAgain.result.isError).toBe(true);
    expect(deleteAgain.result.content[0].text).toContain("nothing was deleted");
  });
});
