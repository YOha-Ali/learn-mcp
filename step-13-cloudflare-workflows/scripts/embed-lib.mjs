// Shared by npm run embed and npm run eval:retrieval: turns texts into vectors,
// either with the real model (Workers AI over its REST API) or with the
// deterministic test embedder.
//
// The real call needs two values in .dev.vars (or the environment):
//   WORKERS_AI_ACCOUNT_ID   your Cloudflare account id (not secret)
//   WORKERS_AI_API_TOKEN    an API token with the Workers AI permission
// They are deliberately NOT called CLOUDFLARE_API_TOKEN: cf reads that name
// from the environment or a .env file and would use this narrow token for
// deploys too. The token is never printed.
import { checkVectors, testEmbed } from "../src/retrieval-core.ts";
import { readVar } from "./migrate.mjs";

const MODEL = "@cf/baai/bge-m3";
const BATCH = 20;

export function embedderFor(kind) {
  if (kind === "test") return async (texts) => checkVectors(texts.map(testEmbed), texts.length);
  const account = readVar("WORKERS_AI_ACCOUNT_ID");
  const token = readVar("WORKERS_AI_API_TOKEN");
  if (!account || !token || token.includes("PASTE_YOUR")) {
    throw new Error("Set WORKERS_AI_ACCOUNT_ID and WORKERS_AI_API_TOKEN in .dev.vars (see .dev.vars.example).");
  }
  return async (texts) => {
    const vectors = [];
    for (let start = 0; start < texts.length; start += BATCH) {
      const batch = texts.slice(start, start + BATCH);
      const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${account}/ai/run/${MODEL}`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ text: batch }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok || body.success === false) {
        const detail = (body.errors ?? []).map((e) => e.message).join("; ") || `HTTP ${response.status}`;
        throw new Error(`Workers AI refused the request: ${detail}`);
      }
      vectors.push(...checkVectors(body.result?.data, batch.length));
    }
    return vectors;
  };
}

export const embedderKindFrom = (args) => (args.includes("--embedder") ? args[args.indexOf("--embedder") + 1] : "real");
