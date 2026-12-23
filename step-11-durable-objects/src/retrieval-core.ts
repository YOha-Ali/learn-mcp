// The pure part of search by meaning: no Worker, no network, no database
// driver. The Worker, the tests and the scripts on your machine (npm run embed,
// npm run eval:retrieval) all import THIS file, so they split documents the
// same way, run the same SQL and use the same threshold.
//
// Because scripts run it directly with Node, imports of this file name the
// extension (./retrieval-core.ts), and it uses no TypeScript-only syntax that
// Node cannot strip (no enums, no parameter properties).

export const EMBEDDING_DIMENSIONS = 1024;

// ---------------------------------------------------------------- passages

export type Rule = { line: number; content: string };

export const MAX_DOCUMENT_CHARS = 20_000;
export const MAX_RULES = 100;

// One passage per rule. A rule is a line that starts with a number and a dot,
// such as "3. No order may be discounted by more than 20%." The passage keeps
// the line number it had in the document, so an answer can say "returns.md,
// line 4". Titles, blank lines and notes are not rules and are left out.
export function splitRules(text: string): Rule[] {
  const rules: Rule[] = [];
  text.split(/\r?\n/).forEach((raw, index) => {
    const match = /^\s*\d+[.)]\s+(\S.*)$/.exec(raw);
    if (match) rules.push({ line: index + 1, content: match[1].trim() });
  });
  return rules;
}

// ---------------------------------------------------------------- vectors

// pgvector reads a vector from text like "[0.1,0.2,...]".
export const vectorLiteral = (vector: number[]) => `[${vector.join(",")}]`;

// Fails loudly unless there is one vector per text and every vector has exactly
// 1,024 finite numbers. A model change that silently changed the size would
// otherwise store garbage, or fail far from the cause.
export function checkVectors(vectors: unknown, expected: number): number[][] {
  if (!Array.isArray(vectors) || vectors.length !== expected) {
    throw new Error(`The embeddings model returned ${Array.isArray(vectors) ? vectors.length : "no"} vectors for ${expected} texts`);
  }
  return vectors.map((vector, i) => {
    if (!Array.isArray(vector) || vector.length !== EMBEDDING_DIMENSIONS || !vector.every((n) => Number.isFinite(n))) {
      throw new Error(
        `Vector ${i} has ${Array.isArray(vector) ? vector.length : "no"} numbers; expected ${EMBEDDING_DIMENSIONS}`,
      );
    }
    return vector as number[];
  });
}

// A deterministic stand-in for the real model, for unit tests and CI. It turns
// the words of a text into a 1,024-number vector, so texts that share words get
// similar vectors. It knows nothing about meaning: it needs no network and no
// Cloudflare login, and it gives the same answer every time.
const STOP_WORDS = new Set(
  "a an and are as at be by can do does for from has have how i if in is it its may me my of on or our so that the their them this to up we what when which who will with you your".split(
    " ",
  ),
);

function stem(word: string): string {
  if (word.length > 4 && word.endsWith("ing")) return word.slice(0, -3);
  if (word.length > 3 && word.endsWith("ed")) return word.slice(0, -2);
  if (word.length > 3 && word.endsWith("s")) return word.slice(0, -1);
  return word;
}

function hash(word: string): number {
  let h = 2166136261;
  for (let i = 0; i < word.length; i++) {
    h ^= word.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) % EMBEDDING_DIMENSIONS;
}

export function testEmbed(text: string): number[] {
  const vector = new Array<number>(EMBEDDING_DIMENSIONS).fill(0);
  for (const word of text.toLowerCase().match(/[a-z0-9]+/g) ?? []) {
    if (word.length > 1 && !STOP_WORDS.has(word)) vector[hash(stem(word))] += 1;
  }
  const length = Math.sqrt(vector.reduce((sum, n) => sum + n * n, 0));
  return length === 0 ? vector : vector.map((n) => n / length);
}

// ---------------------------------------------------------------- the threshold

// The lowest similarity (1 minus cosine distance) a passage may have to be
// returned. Below it the search abstains instead of offering the nearest wrong
// rule. Each embedder has its own scale, so each has its own threshold. The
// real one is tuned with npm run eval:retrieval, which prints every score.
export type EmbedderKind = "test" | "bge-m3";
export const SIMILARITY_THRESHOLD: Record<EmbedderKind, number> = { test: 0.25, "bge-m3": 0.55 };
export const MAX_RESULTS = 3;

// Search by words beside search by meaning for products. Added because the
// question set showed it helps: codes and sizes such as "5L" or "1kg" live in
// product names, and a description's embedding blurs them (see the product
// questions in evals/retrieval.json and npm run eval:retrieval). Set it to
// false to see meaning alone.
export const PRODUCT_SEARCH_USES_WORDS = true;

// ---------------------------------------------------------------- SQL
// Every query names the company as $1. Row-level security would hide other
// companies' rows anyway; the filter is the second lock, and test/querycheck.ts
// fails if a query forgets it.

export const SEARCH_PASSAGES = `
  select d.name as document, p.line, p.content as text,
         (1 - (p.embedding <=> $2::vector))::float8 as similarity
  from policy_passages p
  join policy_documents d on d.org_id = p.org_id and d.id = p.document_id
  where p.org_id = $1
  order by p.embedding <=> $2::vector
  limit ${MAX_RESULTS}`;

export const SEARCH_PRODUCTS = `
  select p.name, c.name as category, p.list_price::float8 as list_price, p.description,
         (1 - (p.description_embedding <=> $2::vector))::float8 as similarity
  from products p
  join categories c on c.org_id = p.org_id and c.id = p.category_id
  where p.org_id = $1 and p.description_embedding is not null
  order by p.description_embedding <=> $2::vector
  limit $3`;

export const SEARCH_PRODUCTS_BY_WORDS = `
  select p.name, c.name as category, p.list_price::float8 as list_price, p.description,
         ts_rank(to_tsvector('simple', p.name || ' ' || coalesce(p.description, '')), plainto_tsquery('simple', $2))::float8 as similarity
  from products p
  join categories c on c.org_id = p.org_id and c.id = p.category_id
  where p.org_id = $1
    and to_tsvector('simple', p.name || ' ' || coalesce(p.description, '')) @@ plainto_tsquery('simple', $2)
  order by similarity desc, p.name
  limit $3`;

export const PASSAGE_QUERIES = {
  searchPassages: SEARCH_PASSAGES,
  searchProducts: SEARCH_PRODUCTS,
  searchProductsByWords: SEARCH_PRODUCTS_BY_WORDS,
};

export type Queryable = { query: (text: string, params?: unknown[]) => Promise<{ rows: unknown[] }> };
export type PassageHit = { document: string; line: number; text: string; similarity: number };
export type ProductHit = { name: string; category: string; list_price: number; description: string | null; similarity: number };

// The passages nearest to a question, and only those above the threshold.
// An empty list means: abstain.
export async function searchPassages(
  db: Queryable,
  orgId: string,
  vector: number[],
  threshold: number,
): Promise<PassageHit[]> {
  const { rows } = await db.query(SEARCH_PASSAGES, [orgId, vectorLiteral(vector)]);
  return (rows as PassageHit[]).filter((r) => r.similarity >= threshold);
}

// Meaning first. When words are switched on, the two rankings are merged with
// reciprocal rank fusion: a product ranked high by either list rises.
export async function searchProducts(
  db: Queryable,
  orgId: string,
  vector: number[],
  threshold: number,
  limit: number,
  words?: string,
): Promise<ProductHit[]> {
  const meaning = ((await db.query(SEARCH_PRODUCTS, [orgId, vectorLiteral(vector), limit])).rows as ProductHit[]).filter(
    (r) => r.similarity >= threshold,
  );
  if (!PRODUCT_SEARCH_USES_WORDS || !words) return meaning;
  const byWords = (await db.query(SEARCH_PRODUCTS_BY_WORDS, [orgId, words, limit])).rows as ProductHit[];
  return mergeRanked(meaning, byWords).slice(0, limit);
}

export function mergeRanked(a: ProductHit[], b: ProductHit[]): ProductHit[] {
  const scores = new Map<string, { hit: ProductHit; score: number }>();
  for (const list of [a, b]) {
    list.forEach((hit, rank) => {
      const entry = scores.get(hit.name) ?? { hit, score: 0 };
      entry.score += 1 / (60 + rank + 1);
      scores.set(hit.name, entry);
    });
  }
  return [...scores.values()].sort((x, y) => y.score - x.score).map((e) => e.hit);
}

// Replaces one document of one company: the old passages go, the new ones are
// stored, in the caller's transaction (so a failure keeps the old version).
// The embeddings are made BEFORE the transaction, so it never waits on the network.
export async function replaceDocument(
  db: Queryable,
  orgId: string,
  name: string,
  rules: Rule[],
  vectors: number[][],
): Promise<void> {
  if (rules.length !== vectors.length) throw new Error("Each rule needs exactly one embedding");
  await db.query("delete from policy_documents where org_id = $1 and name = $2", [orgId, name]);
  const doc = (
    await db.query("insert into policy_documents (org_id, name) values ($1, $2) returning id", [orgId, name])
  ).rows[0] as { id: number | string };
  for (let i = 0; i < rules.length; i++) {
    await db.query(
      "insert into policy_passages (org_id, document_id, line, content, embedding) values ($1, $2, $3, $4, $5::vector)",
      [orgId, doc.id, rules[i].line, rules[i].content, vectorLiteral(vectors[i])],
    );
  }
}

// Writes the plain-English description of each product of one company from the
// shared sample spreadsheet (for companies loaded before migration 0011).
export async function fillDescriptions(db: Queryable, orgId: string): Promise<void> {
  await db.query(
    `update products p set description = s.description
     from staging.products_2nf s
     where p.org_id = $1 and p.name = s.product_name and p.description is distinct from s.description`,
    [orgId],
  );
}

// Embeds every product description of one company that has one.
export async function embedProducts(
  db: Queryable,
  orgId: string,
  embedder: (texts: string[]) => Promise<number[][]>,
): Promise<number> {
  const { rows } = await db.query(
    "select id, description from products where org_id = $1 and description is not null order by id",
    [orgId],
  );
  const products = rows as Array<{ id: number | string; description: string }>;
  const vectors = checkVectors(await embedder(products.map((p) => p.description)), products.length);
  for (let i = 0; i < products.length; i++) {
    await db.query("update products set description_embedding = $3::vector where org_id = $1 and id = $2", [
      orgId,
      products[i].id,
      vectorLiteral(vectors[i]),
    ]);
  }
  return products.length;
}
