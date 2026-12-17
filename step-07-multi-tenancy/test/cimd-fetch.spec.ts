import { afterEach, describe, expect, it, vi } from "vitest";
import { assertPublicHttps, fetchClientMetadataResource } from "../src/cimd-fetch";

const URL_OK = "https://client.example.com/client.json";

afterEach(() => vi.restoreAllMocks());

function answerWith(status: number) {
  return vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValue(new Response(status === 304 ? null : "{}", { status, headers: { location: "https://evil.example.org/x" } }));
}

describe("the CIMD metadata fetcher", () => {
  it.each([301, 302, 303, 307, 308])("refuses a %i redirect", async (status) => {
    answerWith(status);
    await expect(fetchClientMetadataResource(URL_OK)).rejects.toThrow(/redirect/);
  });

  it("lets 304 Not Modified through, for cache revalidation", async () => {
    answerWith(304);
    const response = await fetchClientMetadataResource(URL_OK, { headers: { "If-None-Match": '"abc"' } });
    expect(response.status).toBe(304);
  });

  it("returns a normal 200 answer", async () => {
    answerWith(200);
    const response = await fetchClientMetadataResource(URL_OK);
    expect(response.status).toBe(200);
  });

  it("never asks fetch to follow redirects", async () => {
    const spy = answerWith(200);
    await fetchClientMetadataResource(URL_OK);
    expect(spy.mock.calls[0]?.[1]?.redirect).toBe("manual");
  });

  it("allows only GET and HEAD", async () => {
    answerWith(200);
    await expect(fetchClientMetadataResource(URL_OK, { method: "POST" })).rejects.toThrow(/GET and HEAD/);
  });

  it.each([
    ["http://client.example.com/c.json", /https/],
    ["https://user:pw@client.example.com/c.json", /credentials/],
    ["https://client.example.com:8443/c.json", /port/],
    ["https://127.0.0.1/c.json", /IPv4/],
    ["https://169.254.169.254/latest/meta-data", /IPv4/],
    ["https://[::1]/c.json", /IPv6/],
    ["https://localhost/c.json", /single-label|local/],
    ["https://intranet/c.json", /single-label/],
    ["https://printer.local/c.json", /local or internal/],
    ["https://db.internal/c.json", /local or internal/],
  ])("refuses %s", (address, reason) => {
    expect(() => assertPublicHttps(new URL(address))).toThrow(reason);
  });

  it("accepts an ordinary public https address", () => {
    expect(() => assertPublicHttps(new URL(URL_OK))).not.toThrow();
  });
});
