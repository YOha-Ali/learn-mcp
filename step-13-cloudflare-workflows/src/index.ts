import { requireMcpAuth } from "@better-auth/mcp";
import {
  oauthProviderAuthServerMetadata,
  oauthProviderOpenIdConfigMetadata,
} from "@better-auth/oauth-provider";
import { createMcpHandler } from "agents/mcp/server";
import { getAuth, MCP_RESOURCE, ORG_CLAIM } from "./auth";
import { handleQueue } from "./consumer";
import { acceptInvitation } from "./invitations";
import { acceptInvitationPage, consentPage, selectCompanyPage, signInPage } from "./pages";
import { createServer } from "./server";
import { resolveTenant } from "./tenant";

// Created once, when the Worker starts. The factory builds a new McpServer for
// every request and reads who is calling from the auth info passed below.
const mcpHandler = createMcpHandler(createServer);

function html(body: string): Response {
  return new Response(body, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      // The sign-in pages must never be shown inside another site's frame.
      "content-security-policy": "frame-ancestors 'none'",
      "x-frame-options": "DENY",
    },
  });
}

function jsonRpcError(status: number, message: string): Response {
  return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32001, message } }, { status });
}

// requireMcpAuth answers 401 (with the discovery header) when there is no
// valid token, and calls this function with the verified token claims when
// there is one. The audience must be this server's own /mcp address.
const protectedMcp = (request: Request) =>
  requireMcpAuth(
    getAuth(),
    async (req, claims) => {
      const userId = typeof claims.sub === "string" ? claims.sub : undefined;
      // The company the person chose when they connected (see ORG_CLAIM in auth.ts).
      const claimedOrg = claims[ORG_CLAIM] ?? claims.reference_id;
      const orgId = typeof claimedOrg === "string" ? claimedOrg : undefined;
      if (!userId || !orgId) {
        return jsonRpcError(403, "This connection has no company. Disconnect and connect again, then choose a company.");
      }

      // Membership and role are read from the database on every request, never from the token.
      let tenant;
      try {
        tenant = await resolveTenant(userId, orgId);
      } catch (error) {
        console.error("tenant lookup failed:", error instanceof Error ? error.message : String(error));
        return jsonRpcError(503, "The company's database could not be reached. Try again in a moment.");
      }
      if (tenant === null) {
        return jsonRpcError(403, "You are no longer a member of that company.");
      }

      // Shows which database each company's request used (ids only, no data).
      console.log(`org:${tenant.orgId} tier=${tenant.tier} database=${tenant.database}`);

      return mcpHandler.fetch(req, {
        authInfo: {
          token: "", // the raw token is not passed on to tools
          clientId: String(claims.azp ?? claims.client_id ?? ""),
          scopes: String(claims.scope ?? "").split(" ").filter(Boolean),
          extra: tenant,
        },
      });
    },
    { resource: MCP_RESOURCE },
  )(request);

// The Durable Object class must be exported from the Worker's entry file, and
// named in the exports of cloudflare.config.ts.
export { UserState } from "./user-state";
// The Workflow class too (step 13).
export { SalesReportWorkflow } from "./report-workflow";

export default {
  async fetch(request) {
    const { pathname } = new URL(request.url);

    if (pathname === "/mcp") {
      if (request.method !== "POST") return new Response("Method Not Allowed", { status: 405, headers: { allow: "POST" } });
      return protectedMcp(request);
    }

    if (pathname.startsWith("/api/auth/")) return getAuth().handler(request);

    if (pathname.startsWith("/.well-known/oauth-protected-resource")) return getAuth().handler(request);
    if (pathname.startsWith("/.well-known/oauth-authorization-server")) {
      return oauthProviderAuthServerMetadata(getAuth())(request);
    }
    if (pathname.startsWith("/.well-known/openid-configuration")) {
      return oauthProviderOpenIdConfigMetadata(getAuth())(request);
    }

    if (pathname === "/accept-invitation" && request.method === "POST") return acceptInvitation(request);

    if (request.method === "GET") {
      if (pathname === "/accept-invitation") return html(acceptInvitationPage());
      if (pathname === "/sign-in") return html(signInPage());
      if (pathname === "/consent") return html(consentPage());
      if (pathname === "/select-company") return html(selectCompanyPage());
    }

    return new Response("Not found", { status: 404 });
  },

  // Queue messages (step 12): the import queue and its dead-letter queue.
  async queue(batch) {
    await handleQueue(batch);
  },
} satisfies ExportedHandler<Env>;
