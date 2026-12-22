import { env } from "cloudflare:workers";
import type { AuthInfo } from "@modelcontextprotocol/server";
import { forTenant } from "./db";

// The tenant module: the one place that answers "who is calling, for which
// company, with what role". The user and company come from the verified access
// token, never from anything a tool receives. The role is read from the
// membership table on every request, so removing or demoting someone takes
// effect on their next call.
export type Tier = "shared" | "enterprise";

export type TenantContext = {
  orgId: string;
  userId: string;
  role: string;
  isAdmin: boolean;
  tier: Tier;
  // The binding name of the database this company lives in.
  database: string;
  requestId: string;
};

// Carried with background work (queues, Workflows, tasks, events) in later
// steps. It deliberately has no role: the handler must read the role again.
export type TenantEnvelope = Pick<TenantContext, "orgId" | "userId" | "requestId">;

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

export type Placement = Pick<TenantContext, "tier" | "database">;

const SHARED_DATABASE = "HYPERDRIVE";
const DEDICATED_DATABASE = /^HYPERDRIVE_[A-Z0-9_]+$/;

// Reads the company's tier from the shared database, under row-level security.
// No row means the shared tier.
export async function lookupPlacement(orgId: string): Promise<Placement> {
  const { rows } = await forTenant({ orgId, database: SHARED_DATABASE }, (db) =>
    db.query("select tier, db_binding from control.tenants where org_id = $1", [orgId]),
  );
  const row = rows[0] as { tier: Tier; db_binding: string } | undefined;
  return row ? { tier: row.tier, database: row.db_binding } : { tier: "shared", database: SHARED_DATABASE };
}

// Called once per request. Null means "not a member of this company".
export async function resolveTenant(
  userId: string,
  orgId: string,
  lookup: (orgId: string) => Promise<Placement> = lookupPlacement,
): Promise<Pick<TenantContext, "userId" | "orgId" | "role" | "tier" | "database"> | null> {
  if (!SAFE_ID.test(userId) || !SAFE_ID.test(orgId)) return null;
  const role = await currentRole(orgId, userId);
  if (role === null) return null;
  return { userId, orgId, role, ...(await lookup(orgId)) };
}

// Rebuilds the context inside the MCP server factory from the auth info that
// src/index.ts attached after it verified the token and checked membership.
export function callerFrom(authInfo: AuthInfo | undefined): TenantContext {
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
  const tier: Tier = extra?.tier === "enterprise" ? "enterprise" : "shared";
  const database = typeof extra?.database === "string" ? extra.database : SHARED_DATABASE;
  // An enterprise company must never end up in the shared database by accident.
  const valid = tier === "shared" ? database === SHARED_DATABASE : DEDICATED_DATABASE.test(database);
  if (!valid) throw new Error("This company's database is not set up correctly");
  return { userId, orgId, role, isAdmin: isAdminRole(role), tier, database, requestId: crypto.randomUUID() };
}

const KEY_PART = /^[A-Za-z0-9_.-]{1,64}$/;

// A KV key that always starts with the company: org:<orgId>:settings
export function tenantKey(ctx: Pick<TenantContext, "orgId">, ...parts: string[]): string {
  if (!SAFE_ID.test(ctx.orgId) || parts.length === 0 || !parts.every((p) => KEY_PART.test(p))) {
    throw new Error("Invalid tenant key");
  }
  return ["org", ctx.orgId, ...parts].join(":");
}

// The name of one person's Durable Object inside one company.
export function tenantObjectName(ctx: Pick<TenantContext, "orgId" | "userId">): string {
  if (!SAFE_ID.test(ctx.userId)) throw new Error("Invalid tenant key");
  return tenantKey(ctx, "user", ctx.userId);
}

export function tenantEnvelope(ctx: TenantContext): TenantEnvelope {
  return { orgId: ctx.orgId, userId: ctx.userId, requestId: ctx.requestId };
}
