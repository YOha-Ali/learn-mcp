import { env } from "cloudflare:workers";
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { userStateFor } from "../src/limits";
import { tenantObjectName } from "../src/tenant";
import { decide, DRAFT_MAX_LINES, DRAFT_TTL_MS, LINE_MAX_QUANTITY, WINDOW_MS, WRITE_LIMIT, type UserState } from "../src/user-state";

// These tests need no database. They check the Durable Object itself: how it is
// named, that its limit is exact, and that its draft and alarm behave.

const who = (userId: string, orgId = "org_acme") => ({ userId, orgId });

describe("the rate-limit decision", () => {
  const hits = (n: number, at = 1_000) => Array.from({ length: n }, (_, i) => at + i);

  it("allows a call while fewer than 20 are inside the minute", () => {
    expect(decide(hits(WRITE_LIMIT - 1), 2_000)).toEqual({ allowed: true });
  });

  it("refuses the 21st call and says how long to wait, rounded up", () => {
    const verdict = decide(hits(WRITE_LIMIT, 10_000), 30_000);
    expect(verdict).toEqual({ allowed: false, retry_after_seconds: 40 });
  });

  it("opens again as the oldest call leaves the window", () => {
    const old = hits(WRITE_LIMIT, 10_000);
    expect(decide(old, 10_000 + WINDOW_MS - 1).allowed).toBe(false);
    expect(decide(old, 10_000 + WINDOW_MS + WRITE_LIMIT).allowed).toBe(true);
  });
});

describe("how each person's object is named", () => {
  it("uses org:<orgId>:user:<userId>, built from the verified ids", () => {
    expect(tenantObjectName(who("user_alice"))).toBe("org:org_acme:user:user_alice");
    const namespace = env.USER_STATE as DurableObjectNamespace<UserState>;
    expect(userStateFor(who("user_alice")).id.toString()).toBe(
      namespace.idFromName("org:org_acme:user:user_alice").toString(),
    );
  });

  it("gives the same user id in two companies two different objects", () => {
    expect(userStateFor(who("user_same", "org_acme")).id.toString()).not.toBe(
      userStateFor(who("user_same", "org_other")).id.toString(),
    );
  });

  it("refuses an id that could change the meaning of the name", () => {
    expect(() => tenantObjectName({ orgId: "org_acme", userId: "x:y" })).toThrow();
    expect(() => tenantObjectName({ orgId: "org_acme", userId: "*" })).toThrow();
  });

  it("keeps a draft private to its company, even for the same user id", async () => {
    const a = userStateFor(who("user_twin", "org_acme"));
    const b = userStateFor(who("user_twin", "org_other"));
    await a.changeDraft({ customer_email: "a@acme.test", add: [{ product_name: "A4 Paper Ream", quantity: 2 }] });
    expect(await b.getDraft()).toBeNull();
    expect((await a.getDraft())?.lines).toEqual([{ product_name: "A4 Paper Ream", quantity: 2 }]);
  });
});

describe("the write limit", () => {
  it("lets exactly 20 through when 30 calls arrive at the same moment", async () => {
    const stub = userStateFor(who("user_burst"));
    const verdicts = await Promise.all(Array.from({ length: 30 }, () => stub.takeWrite()));
    expect(verdicts.filter((v) => v.allowed)).toHaveLength(WRITE_LIMIT);
    expect(verdicts.filter((v) => !v.allowed)).toHaveLength(30 - WRITE_LIMIT);
  });

  it("says how long to wait, and opens again once the minute has passed", async () => {
    const stub = userStateFor(who("user_wait"));
    for (let i = 0; i < WRITE_LIMIT; i++) expect((await stub.takeWrite()).allowed).toBe(true);
    const blocked = await stub.takeWrite();
    expect(blocked.allowed).toBe(false);
    if (!blocked.allowed) {
      expect(blocked.retry_after_seconds).toBeGreaterThan(0);
      expect(blocked.retry_after_seconds).toBeLessThanOrEqual(60);
    }
    // Move every recorded call to just over a minute ago, as if a minute went by.
    await runInDurableObject(stub, async (_instance: UserState, state) => {
      state.storage.sql.exec("update write_hit set at = at - ?", WINDOW_MS + 1_000);
    });
    expect((await stub.takeWrite()).allowed).toBe(true);
  });

  it("counts each person apart", async () => {
    const busy = userStateFor(who("user_busy"));
    const calm = userStateFor(who("user_calm"));
    for (let i = 0; i < WRITE_LIMIT; i++) await busy.takeWrite();
    expect((await busy.takeWrite()).allowed).toBe(false);
    expect((await calm.takeWrite()).allowed).toBe(true);
    // The same user id in another company has its own count too.
    expect((await userStateFor(who("user_busy", "org_other")).takeWrite()).allowed).toBe(true);
  });
});

describe("the draft", () => {
  it("adds quantities to a product already in the draft and keeps the order of lines", async () => {
    const stub = userStateFor(who("user_lines"));
    await stub.changeDraft({ add: [{ product_name: "A4 Paper Ream", quantity: 2 }, { product_name: "Stapler", quantity: 1 }] });
    const result = await stub.changeDraft({ add: [{ product_name: "A4 Paper Ream", quantity: 3 }], customer_email: "x@y.test" });
    expect(result.ok && result.draft.lines).toEqual([
      { product_name: "A4 Paper Ream", quantity: 5 },
      { product_name: "Stapler", quantity: 1 },
    ]);
    expect(result.ok && result.draft.customer_email).toBe("x@y.test");
  });

  it("keeps the same draft id while it changes, and changes one field without losing the others", async () => {
    const stub = userStateFor(who("user_id"));
    const first = await stub.changeDraft({ customer_email: "x@y.test", ship_city: "Lahore" });
    const second = await stub.changeDraft({ order_date: "2026-03-01" });
    expect(first.ok && second.ok && first.draft.draft_id === second.draft.draft_id).toBe(true);
    expect(second.ok && second.draft).toMatchObject({ customer_email: "x@y.test", ship_city: "Lahore", order_date: "2026-03-01" });
  });

  it("removes products", async () => {
    const stub = userStateFor(who("user_remove"));
    await stub.changeDraft({ add: [{ product_name: "A", quantity: 1 }, { product_name: "B", quantity: 1 }] });
    const result = await stub.changeDraft({ remove: ["A", "Not there"] });
    expect(result.ok && result.draft.lines.map((l) => l.product_name)).toEqual(["B"]);
  });

  it("refuses a line over the quantity limit, and changes nothing", async () => {
    const stub = userStateFor(who("user_big"));
    await stub.changeDraft({ add: [{ product_name: "A", quantity: LINE_MAX_QUANTITY - 1 }] });
    const result = await stub.changeDraft({ add: [{ product_name: "A", quantity: 2 }, { product_name: "B", quantity: 1 }] });
    expect(result.ok).toBe(false);
    expect((await stub.getDraft())?.lines).toEqual([{ product_name: "A", quantity: LINE_MAX_QUANTITY - 1 }]);
  });

  it("refuses a draft with more than 50 products, and changes nothing", async () => {
    const stub = userStateFor(who("user_many"));
    const lines = (from: number, n: number) => Array.from({ length: n }, (_, i) => ({ product_name: `P${from + i}`, quantity: 1 }));
    expect((await stub.changeDraft({ add: lines(0, DRAFT_MAX_LINES) })).ok).toBe(true);
    expect((await stub.changeDraft({ add: lines(DRAFT_MAX_LINES, 1) })).ok).toBe(false);
    expect((await stub.getDraft())?.lines).toHaveLength(DRAFT_MAX_LINES);
  });

  it("clears only the draft it is told to, so a late submit cannot wipe a newer draft", async () => {
    const stub = userStateFor(who("user_late"));
    const first = await stub.changeDraft({ add: [{ product_name: "A", quantity: 1 }] });
    expect((await stub.clearDraft("not-this-one")).cleared).toBe(false);
    expect((await stub.getDraft())?.lines).toHaveLength(1);
    expect(first.ok && (await stub.clearDraft(first.draft.draft_id)).cleared).toBe(true);
    expect(await stub.getDraft()).toBeNull();
    // A new draft gets a new id.
    const next = await stub.changeDraft({ add: [{ product_name: "A", quantity: 1 }] });
    expect(first.ok && next.ok && first.draft.draft_id !== next.draft.draft_id).toBe(true);
  });
});

describe("the alarm", () => {
  it("clears a draft that was left alone for a day", async () => {
    const stub = userStateFor(who("user_stale"));
    await stub.changeDraft({ customer_email: "x@y.test", add: [{ product_name: "A", quantity: 1 }] });
    await runInDurableObject(stub, async (_instance: UserState, state) => {
      state.storage.sql.exec("update draft set updated_at = updated_at - ?", DRAFT_TTL_MS + 1_000);
    });
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect(await stub.getDraft()).toBeNull();
  });

  it("keeps a draft that was used since the alarm was set, and waits for its new time", async () => {
    const stub = userStateFor(who("user_fresh"));
    await stub.changeDraft({ add: [{ product_name: "A", quantity: 1 }] });
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect((await stub.getDraft())?.lines).toHaveLength(1);
    // It is set again for 24 hours after the last change.
    const alarm = await runInDurableObject(stub, async (_instance: UserState, state) => state.storage.getAlarm());
    expect(alarm).not.toBeNull();
    expect((alarm as number) - Date.now()).toBeGreaterThan(DRAFT_TTL_MS - 60_000);
  });

  it("sets no alarm for a person who never made a draft", async () => {
    const stub = userStateFor(who("user_never"));
    await stub.takeWrite();
    const alarm = await runInDurableObject(stub, async (_instance: UserState, state) => state.storage.getAlarm());
    expect(alarm).toBeNull();
  });
});
