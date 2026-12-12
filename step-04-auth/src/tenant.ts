import { env } from "cloudflare:workers";
import type { AuthInfo } from "@modelcontextprotocol/server";

// Who is calling, as the server knows it. The user and the company come from
// the verified access token, never from anything a tool receives. The role is
// looked up in the membership table on every request, so removing or demoting
// someone takes effect on their next call.
export type Caller = {
  userId: string;
  orgId: string;
  role: string;
  isAdmin: boolean;
};

// Better Auth ids are short random strings. Refusing anything else keeps a
// stray ":" or "*" from ever changing the meaning of a KV key.
const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/;

// Better Auth's organization plugin has three roles: owner, admin and member.
// A person can hold several, stored as a comma-separated list.
export function isAdminRole(role: string): boolean {
  return role.split(",").some((r) => r.trim() === "admin" || r.trim() === "owner");
}

// The caller's current role in this company, or null if they are not a member.
export async function currentRole(orgId: string, userId: string): Promise<string | null> {
  const row = await env.AUTH_DB.prepare(
    "SELECT role FROM member WHERE organizationId = ?1 AND userId = ?2 LIMIT 1",
  )
    .bind(orgId, userId)
    .first<{ role: string }>();
  return row ? row.role : null;
}

// Rebuilds the caller inside the MCP server factory from the auth info that
// src/index.ts attached after it verified the token and checked membership.
export function callerFrom(authInfo: AuthInfo | undefined): Caller {
  const extra = authInfo?.extra;
  const userId = extra?.userId;
  const orgId = extra?.orgId;
  const role = extra?.role;
  if (
    typeof userId !== "string" ||
    typeof orgId !== "string" ||
    typeof role !== "string" ||
    !SAFE_ID.test(userId) ||
    !SAFE_ID.test(orgId)
  ) {
    throw new Error("Not signed in");
  }
  return { userId, orgId, role, isAdmin: isAdminRole(role) };
}

// Every KV key starts with the company and the owner, built only here.
export const notePrefix = (caller: Pick<Caller, "orgId" | "userId">) =>
  `org:${caller.orgId}:user:${caller.userId}:note:`;

export const noteKey = (caller: Pick<Caller, "orgId" | "userId">, noteId: string) =>
  notePrefix(caller) + noteId;
