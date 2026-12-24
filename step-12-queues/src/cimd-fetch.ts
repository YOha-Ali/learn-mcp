// The fetcher Better Auth's CIMD plugin uses to download a client's metadata
// document (and, for some clients, its jwks_uri keys). The client's URL comes
// from an untrusted caller, so this is a server-side request forgery risk.
//
// What this fetcher enforces itself:
//   - https only, no credentials in the URL, port 443 only
//   - no IP-address hosts, and no local or single-label names
//   - GET and HEAD only
//   - redirects are never followed: any 3xx is refused, except 304 Not
//     Modified, which Better Auth needs when it revalidates a cached document
//     with If-None-Match
//
// What it cannot do on Workers: resolve the hostname once and pin the
// connection to a checked address (Better Auth's Node transport does that).
// A Worker has no DNS access of its own. It relies on Cloudflare's network
// not letting a Worker connect to private or loopback addresses. That is a
// property of the platform, not something this file proves, so the security
// review in NOTES.md records it.

const BLOCKED_SUFFIX = /(^|\.)(localhost|local|internal|localdomain)$/;

export function assertPublicHttps(url: URL): void {
  if (url.protocol !== "https:") throw new Error("CIMD fetch refused: only https URLs are allowed");
  if (url.username || url.password) throw new Error("CIMD fetch refused: credentials in the URL");
  if (url.port && url.port !== "443") throw new Error("CIMD fetch refused: only port 443 is allowed");

  const host = url.hostname.toLowerCase();
  if (host.startsWith("[") || host.includes(":")) throw new Error("CIMD fetch refused: IPv6 address host");
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) throw new Error("CIMD fetch refused: IPv4 address host");
  if (!host.includes(".")) throw new Error("CIMD fetch refused: single-label host");
  if (BLOCKED_SUFFIX.test(host)) throw new Error("CIMD fetch refused: local or internal host name");
}

export async function fetchClientMetadataResource(
  input: RequestInfo | URL,
  init?: RequestInit,
): Promise<Response> {
  const url = new URL(input instanceof Request ? input.url : String(input));
  assertPublicHttps(url);

  const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
  if (method !== "GET" && method !== "HEAD") {
    throw new Error("CIMD fetch refused: only GET and HEAD are allowed");
  }

  const response = await fetch(url.href, { ...init, method, redirect: "manual" });

  // 304 Not Modified is a normal answer to a conditional request. Every other
  // 3xx is a redirect, and following it would skip the checks above.
  if (response.status >= 300 && response.status < 400 && response.status !== 304) {
    throw new Error(`CIMD fetch refused: redirect (${response.status}) from ${url.origin}`);
  }
  return response;
}
