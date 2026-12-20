import { env, exports } from "cloudflare:workers";
import { getMigrations } from "better-auth/db/migration";
import { beforeAll, describe, expect, it } from "vitest";
import { getAuth } from "../../src/auth";
import { currentRole } from "../../src/tenant";
import { callTool, type Who } from "../helpers";

// Invitations and removal, on Better Auth's real tables in the local D1.

const base = () => env.BETTER_AUTH_URL;
const origin = () => new URL(base()).origin;

type Person = { userId: string; orgId: string; cookie: string; email: string };

async function signUp(address: string): Promise<Person> {
  const response = await exports.default.fetch(
    new Request(`${base()}/api/auth/sign-up/email`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: origin() },
      body: JSON.stringify({ email: address, password: "a-long-test-password", name: address }),
    }),
  );
  expect(response.status, await response.clone().text()).toBe(200);
  const cookie = response.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  const row = await env.AUTH_DB.prepare(
    'SELECT u.id AS userId, m.organizationId AS orgId FROM "user" u JOIN member m ON m.userId = u.id WHERE u.email = ?1',
  )
    .bind(address)
    .first<{ userId: string; orgId: string }>();
  return { ...row!, cookie, email: address };
}

const accept = (person: Person, id: string, from = origin()) =>
  exports.default.fetch(
    new Request(`${base()}/accept-invitation`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: from, cookie: person.cookie },
      body: JSON.stringify({ id }),
    }),
  );

// Marks the email verified, then signs in again so the session sees it.
async function verify(person: Person): Promise<Person> {
  await env.AUTH_DB.prepare('UPDATE "user" SET emailVerified = 1 WHERE id = ?1').bind(person.userId).run();
  const response = await exports.default.fetch(
    new Request(`${base()}/api/auth/sign-in/email`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: origin() },
      body: JSON.stringify({ email: person.email, password: "a-long-test-password" }),
    }),
  );
  const cookie = response.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  return { ...person, cookie };
}

let owner: Person;
let guest: Person;
let stranger: Person;
let asOwnerOfA: Who;

beforeAll(async () => {
  const { runMigrations } = await getMigrations(getAuth().options);
  await runMigrations();
  owner = await signUp("owner@a.test");
  guest = await signUp("guest@a.test");
  stranger = await signUp("stranger@b.test");
  asOwnerOfA = { userId: owner.userId, orgId: owner.orgId, role: "owner" };
}, 60_000);

async function invite() {
  const reply = await callTool(asOwnerOfA, "invite_member", { email: guest.email });
  expect(reply.result.isError, JSON.stringify(reply.result)).toBeFalsy();
  return new URL(reply.result.structuredContent.accept_url).searchParams.get("id")!;
}

describe("a company's members", () => {
  it("refuses to let a member invite or remove", async () => {
    const member: Who = { ...asOwnerOfA, role: "member" };
    for (const tool of ["invite_member", "remove_member"]) {
      const reply = await callTool(member, tool, { email: guest.email });
      expect(reply.result.content[0].text).toContain("403");
    }
  });

  it("accepts an invitation only for the invited, verified, signed-in person", async () => {
    const id = await invite();
    expect((await accept(stranger, id)).status).toBe(404);
    expect((await accept({ ...guest, cookie: "" }, id)).status).toBe(401);
    expect((await accept(guest, id, "https://evil.example")).status).toBe(403);
    expect((await accept(guest, id)).status).toBe(403); // email not verified
    expect(await currentRole(owner.orgId, guest.userId)).toBeNull();

    guest = await verify(guest);
    const done = await accept(guest, id);
    expect(done.status, await done.clone().text()).toBe(200);
    expect(await currentRole(owner.orgId, guest.userId)).toBe("member");
    expect((await accept(guest, id)).status).toBe(404); // used once only
  });

  it("lists only the companies the caller belongs to", async () => {
    const reply = await callTool({ userId: guest.userId, orgId: owner.orgId, role: "member" }, "list_my_companies", {});
    expect(reply.result.structuredContent.companies).toHaveLength(2);
    expect(JSON.stringify(reply.result)).not.toContain("stranger@b.test");
  });

  it("removes a member, but never yourself or another company's member", async () => {
    const self = await callTool(asOwnerOfA, "remove_member", { email: owner.email });
    expect(self.result.isError).toBe(true);
    const outsider = await callTool(asOwnerOfA, "remove_member", { email: stranger.email });
    expect(outsider.result.isError).toBe(true);
    expect(await currentRole(stranger.orgId, stranger.userId)).toBe("owner");

    const removed = await callTool(asOwnerOfA, "remove_member", { email: guest.email });
    expect(removed.result.isError, JSON.stringify(removed.result)).toBeFalsy();
    expect(await currentRole(owner.orgId, guest.userId)).toBeNull();
  });
});
