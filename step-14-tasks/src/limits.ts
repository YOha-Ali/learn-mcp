import { env } from "cloudflare:workers";
import { reply } from "./replies";
import { type TenantContext, tenantObjectName } from "./tenant";
import type { UserState } from "./user-state";

// The signed-in person's own Durable Object. The name is built from the
// verified company and user (org:<orgId>:user:<userId>), never from tool input,
// so two people never share an object, even with the same user id in two companies.
export function userStateFor(caller: Pick<TenantContext, "orgId" | "userId">) {
  const namespace = env.USER_STATE as DurableObjectNamespace<UserState>;
  return namespace.get(namespace.idFromName(tenantObjectName(caller)));
}

// Counts one write call for this person. Null means go ahead. Otherwise it is
// an error the model can act on: it says how long to wait.
export async function checkWriteLimit(caller: TenantContext) {
  try {
    const verdict = await userStateFor(caller).takeWrite();
    if (verdict.allowed) return null;
    return reply(
      `Rate limit: at most 20 changes per minute per person, and you have used them. Nothing was changed. Wait ${verdict.retry_after_seconds} second(s), then try again.`,
      true,
    );
  } catch (error) {
    // Fail closed: if the limit cannot be checked, the write does not run.
    console.error("rate limit check failed:", error instanceof Error ? error.message : String(error));
    return reply("The change limit could not be checked just now, so nothing was changed. Try again in a moment.", true);
  }
}

// Wraps the handler of a tool that changes data, so it counts against the limit
// before it does anything else.
export function limited<A extends unknown[], R>(caller: TenantContext, handler: (...args: A) => Promise<R>) {
  return async (...args: A): Promise<R | NonNullable<Awaited<ReturnType<typeof checkWriteLimit>>>> => {
    const blocked = await checkWriteLimit(caller);
    if (blocked) return blocked;
    return handler(...args);
  };
}
