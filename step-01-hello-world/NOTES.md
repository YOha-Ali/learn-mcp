https://learn-mcp-step-01.yoha.workers.dev/mcp

# Step 01: Hello World, a minimal remote MCP server

A stateless remote MCP server on Cloudflare Workers (Streamable HTTP, no auth) with two tools:

- `greet`: takes a required `name` and returns a friendly greeting.
- `get_time`: takes an optional IANA `timezone` (default UTC) and returns the current time. An unknown timezone returns a tool error instead of crashing.

The Worker is named `learn-mcp-step-01` and serves `/mcp` through Cloudflare's `createMcpHandler` (`agents/mcp/server`) with MCP SDK v2 (`@modelcontextprotocol/server`).

## How it works

- `src/index.ts` creates the handler once at module level and only delegates `fetch()` to it.
- `src/server.ts` exports `createServer()`, which builds a new `McpServer` and registers both tools on every request. Nothing about a request is kept in module scope, so any copy of the Worker can answer any request.
- Anything that must last between calls would belong in a store (KV, D1, Neon or a Durable Object), not in memory.

## Run it locally

From `step-01-hello-world/` (Node.js 24 or later):

```powershell
npm install
npm run dev
```

The server is then at `http://127.0.0.1:8787/mcp`.

## Test it

```powershell
npm run typecheck
npm test
```

- `npm run typecheck` runs `wrangler types && tsc`.
- `npm test` runs a Vitest test with `@cloudflare/vitest-plugin` that sends 20 concurrent `greet` calls with different names and checks that each reply contains only its own name.

To try the tools by hand, start `npm run dev`, then run `npx @modelcontextprotocol/inspector` in a second terminal. Add a Streamable HTTP server with the URL `http://127.0.0.1:8787/mcp` (or the live URL above), connect, and call `greet` and `get_time` from the Tools tab.

## Deploy

```powershell
npx wrangler login
npm run deploy
```

`wrangler login` opens a browser to approve access, with no token to copy. The first deploy asks for a workers.dev subdomain.

## Connect a client

- **Claude (claude.ai or Claude Desktop):** Customize, Connectors, Add custom connector. Use the live `/mcp` URL above and choose no sign-in.
- **ChatGPT:** Plugins, plus button, Add custom MCP server. Use the same URL with no authentication, install the plugin, then type `@` and pick it in a chat.

Test prompt for both: "Use the greet tool to greet Ali, and then use get_time to tell me the time in Asia/Karachi."

Screenshots of both clients calling the tools: `claude.png` and `chatgpt.png`.

## Things that went wrong, and the fixes

- **`ERESOLVE` on install:** `agents@0.35.0` needs exactly `@modelcontextprotocol/server@2.4.0` (a peer dependency), not the 2.3.1 shown in the docs. Install matching versions instead of using `--force`.
- **"Compatibility date is in the future":** Cloudflare compares against the UTC date. In Karachi the local date can be a day ahead, so use the UTC date.
- **Vitest "ESM only" error:** the config is named `vitest.config.mts` so that it loads as an ES module.
- **Test got 403 "Missing Host header":** the handler checks `Host`, and the in-process `fetch` in the test does not add one, so the test sets `Host: localhost`. The server's origin and host checks are left at their defaults.

## Known gaps

- The server has no auth, and the handler's default CORS allows any origin. That is fine for two harmless tools, but not for anything that touches private data.

## Reflection

I learned how to build a stateless remote MCP server on Cloudflare Workers (`learn-mcp-step-01`) with `greet` and `get_time` tools and connect it to Claude and ChatGPT.
The hardest part was getting past dependency and `compatibility_date` issues (since Karachi local time was a day ahead of UTC), which I fixed by using the UTC `compatibility_date` and testing the server with the MCP Inspector before connecting the clients.
Next, I want to learn how to add authentication and user sign-in to protect MCP servers.