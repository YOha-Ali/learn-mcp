import { exports } from "cloudflare:workers";
import { getMigrations } from "better-auth/db/migration";
import { beforeAll, describe, expect, it } from "vitest";
import { getAuth } from "../src/auth";

const get = (path: string) => exports.default.fetch(new Request(`http://localhost${path}`));

describe("the sign-in layer", () => {
  beforeAll(async () => {
    // Create Better Auth's tables in the local test database.
    const { runMigrations } = await getMigrations(getAuth().options);
    await runMigrations();
  }, 30_000);

  it("answers /mcp with 401 and a discovery header when there is no token", async () => {
    const response = await exports.default.fetch(
      new Request("http://localhost/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
      }),
    );
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toContain("resource_metadata");
  });

  it("refuses a made-up token", async () => {
    const response = await exports.default.fetch(
      new Request("http://localhost/mcp", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
          Authorization: "Bearer not-a-real-token",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
      }),
    );
    expect(response.status).toBe(401);
  });

  it("refuses GET on /mcp", async () => {
    const response = await get("/mcp");
    expect(response.status).toBe(405);
  });

  it("publishes the protected-resource metadata", async () => {
    const response = await get("/.well-known/oauth-protected-resource");
    expect(response.status).toBe(200);
    const body = (await response.json()) as { resource: string; authorization_servers: string[] };
    expect(body.resource.endsWith("/mcp")).toBe(true);
    expect(body.authorization_servers.length).toBeGreaterThan(0);
  });

  it("publishes the authorization-server metadata, with client ID metadata documents on", async () => {
    const response = await get("/.well-known/oauth-authorization-server/api/auth");
    expect(response.status).toBe(200);
    const body = (await response.json()) as { client_id_metadata_document_supported?: boolean };
    expect(body.client_id_metadata_document_supported).toBe(true);
  });

  it("serves the sign-in page so it cannot be framed", async () => {
    const response = await get("/sign-in");
    expect(response.status).toBe(200);
    expect(response.headers.get("x-frame-options")).toBe("DENY");
    expect(await response.text()).toContain("Sign in");
  });
});
