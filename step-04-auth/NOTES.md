Live server: https://learn-mcp-step-04.yoha.workers.dev/mcp

# Step 04: Sign-in, Companies and Per-user Notes

## What I built

The Step 03 notes server, now behind a sign-in:

- **Better Auth on Cloudflare D1** is the OAuth server. Plugins: `mcp()` (the OAuth server and the `/mcp` token check), `jwt()`, `organization()` and `cimd()`. Sign-in is email and password, on small pages the Worker serves itself (`/sign-in`, `/select-company`, `/consent`).
- **Companies.** A new user gets a personal company and owns it. When someone connects Claude or ChatGPT, a "choose a company" step runs after sign-in and before consent, and the choice is stored with the consent.
- **`/mcp` needs a token.** Without one it answers `401` with a `WWW-Authenticate` header that points to `/.well-known/oauth-protected-resource/mcp`.
- **Per-user notes.** Every KV key is `org:<orgId>:user:<userId>:note:<noteId>`, and every tool, resource and prompt reads only the caller's own prefix.
- **`list_company_members`** works for company admins and owners only; a member gets a `403:` error.
- Notes are in a new KV namespace and the sign-in data is in a new D1 database, so Steps 01 to 03 are untouched.

## How a connection works

1. The client calls `/mcp` and gets `401`, then reads the discovery documents.
2. It sends the person to `/api/auth/oauth2/authorize`, then `/sign-in`, then `/select-company`, then `/consent`.
3. The client gets an access token for exactly this server (`aud` is `/mcp`).
4. On every `/mcp` call the Worker verifies the token, takes the user from `sub` and the company from a custom claim, and looks up the **current role in D1**. The role is never taken from the token, and nothing about the user or company ever comes from a tool argument.

Claude identified itself with a Client ID Metadata Document: the consent row in D1 shows the client as `https://claude.ai/oauth/mcp-oauth-client-metadata`. Dynamic Client Registration is not turned on.

## Tenant isolation decisions

- Company and user come from the verified token and the membership table, never from a tool input. The KV prefix is built in one place, `src/tenant.ts`, and ids are checked against a strict pattern first.
- A missing note, a malformed id and another person's note all get the same answer, so a caller learns nothing about which ids exist.
- I removed the list-changed notification from Step 03. It is sent to every open stream, so one company could learn that another company had saved a note.
- Tests (`test/isolation.spec.ts`): another user in the same company, and the same user in another company, cannot list, read (tool and resource) or delete a note; a member cannot call the admin tool; an admin sees only their own company.

## Problems I hit

- Better Auth 1.7.30 does not put the chosen company into the access token on its own. The token had no company claim and every call got `403`. The fix was `customAccessTokenClaims`, which adds it and refuses to issue a token to someone who has left that company.
- A direct handler test needs a `Host` header, or the MCP handler answers 403 before any tool runs.

## Security review

Done by reading the config and the code, not by an outside test.

| Area | What I checked | Result |
| --- | --- | --- |
| Token validation | `requireMcpAuth` checks signature, issuer, expiry and that the audience is this server's own `/mcp` | OK |
| Session JWTs | `/token` is disabled and the JWT header is switched off, so a session JWT cannot be used as an access token | OK |
| Role | Looked up in D1 on every request | OK |
| Redirect URIs | Come from the client's metadata document; no open registration | OK, not tested end to end |
| CIMD fetcher | `src/cimd-fetch.ts`: https only, port 443, no IP, local or single-label hosts, GET and HEAD only, redirects refused. Tests for 301, 302, 303, 307 and 308 refused and 304 allowed | OK |
| Secrets | `BETTER_AUTH_SECRET` is a Wrangler secret; `.dev.vars` is git-ignored; only `.dev.vars.example` is committed | OK |
| CORS | No extra CORS headers added by my code | OK |
| Preview URLs | Switched off, so only the main URL reaches the database | Fixed |
| Frames | Sign-in pages send `X-Frame-Options: DENY` | OK |

Things still weak, and not fixed:

- **The CIMD fetcher cannot pin the address.** On Workers there is no DNS step to check, so it relies on Cloudflare not letting a Worker connect to private addresses. I did not prove that.
- **Email is not verified.** Anyone can create an account with any email address. There is no mail sender in this step.
- **Rate limiting** is Better Auth's default, held in memory per Worker instance, so it is weak.
- **Dynamic Client Registration is off.** If a client turns out to need it, turning it on would let anyone register a client without signing in.

I skipped the optional SSO part (README prompt 9).

## What I saw in ChatGPT

ChatGPT connected to `https://learn-mcp-step-04.yoha.workers.dev/mcp` using OAuth 2.1 with CIMD and redirected me to my Better Auth sign-in and organization consent page. After signing in with the same account and organization, ChatGPT immediately listed the Karachi Foods note I had created in Claude (`n_1cea4706`), confirming cross-client tenant isolation. The client ID it used was `https://chatgpt.com/oauth/client.json`.

## Defence

https://drive.google.com/file/d/1yJd4xcfoZ6jxYpvnVl-qX3yAYuCLnzrS/view?usp=sharing

## Practice

 1 B, 2 C, 3 D, 4 A, 5 B, 6 C, 7 A, 8 D, 9 C, 10 A, 11 B, 12 D, 13 C, 14 B, 15 A

## Reflection

I learned how OAuth 2.1 with Better Auth and CIMD embeds a user's identity and organization (`reference_id`) into the access token so MCP tools enforce tenant isolation without trusting tool arguments.
The hardest part was getting Claude to connect to the MCP server—even after signing in, Claude kept refusing requests and I had to reconnect 3–4 times before fixing the token audience/resource verification mismatch and redeploying.
Next, I want to learn on my own how to implement role-based permissions (admin vs. read-only member) and multi-organization switching inside an authenticated MCP server.