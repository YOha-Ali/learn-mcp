import { env } from "cloudflare:workers";
import { checkVectors, testEmbed, type EmbedderKind } from "./retrieval-core";

// Embeddings for the Worker: the passages a document is split into, and every
// question a user asks. Both MUST come from the same model, because a
// similarity between vectors from two different models means nothing.
export const MODEL = "@cf/baai/bge-m3";

// The deployed Worker has no EMBEDDER variable and always uses Workers AI.
// Only the test configuration sets EMBEDDER to "test".
export function embedderKind(): EmbedderKind {
  return (env as unknown as { EMBEDDER?: string }).EMBEDDER === "test" ? "test" : "bge-m3";
}

const BATCH = 50;

// One vector of 1,024 numbers per text, in the same order. Fails loudly if the
// model returns anything else.
export async function embed(texts: string[]): Promise<number[][]> {
  if (texts.length === 0) return [];
  if (embedderKind() === "test") return checkVectors(texts.map(testEmbed), texts.length);

  const ai = env.AI as unknown as { run: (model: string, input: { text: string[] }) => Promise<{ data?: unknown }> };
  const vectors: number[][] = [];
  for (let start = 0; start < texts.length; start += BATCH) {
    const batch = texts.slice(start, start + BATCH);
    const result = await ai.run(MODEL, { text: batch });
    vectors.push(...checkVectors(result.data, batch.length));
  }
  return vectors;
}
