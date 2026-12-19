// Measures retrieval with the fixed question set in evals/retrieval.json, using
// the REAL model by default, and fails (exit code 1) if either number is worse
// than the baseline in evals/baseline.json.
//
//   npm run eval:retrieval                 real model (needs WORKERS_AI_* in .dev.vars)
//   npm run eval:retrieval -- --embedder test
//
// It embeds the policies and product descriptions in memory and compares with
// cosine similarity, so it measures the model, the passages and the threshold,
// and needs no company in the database. (CI runs the same questions through the
// real tools and database, with the test embedder: test/retrieval.spec.ts.)
//
// Every similarity is printed, so you can see how far the answers are above
// the threshold and how far the abstentions are below it, and tune the
// threshold in src/retrieval-core.ts.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { cosine, scorePolicies, scoreProducts, worseThan } from "../src/eval-core.ts";
import { MAX_RESULTS, SIMILARITY_THRESHOLD, splitRules } from "../src/retrieval-core.ts";
import { embedderFor, embedderKindFrom } from "./embed-lib.mjs";
import { connectionFor } from "./migrate.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const kind = embedderKindFrom(args) === "test" ? "test" : "bge-m3";
const threshold = SIMILARITY_THRESHOLD[kind];
const readJson = (...p) => JSON.parse(fs.readFileSync(path.join(root, ...p), "utf8"));
const fmt = (n) => n.toFixed(3);

async function productDescriptions() {
  const client = new pg.Client({ connectionString: connectionFor("OWNER_DATABASE_URL") });
  client.on("error", () => undefined);
  await client.connect();
  try {
    const { rows } = await client.query(
      "select product_name as name, description from staging.products_2nf where description is not null order by 1",
    );
    return rows;
  } finally {
    await client.end();
  }
}

async function main() {
  const embed = embedderFor(embedderKindFrom(args));
  const { questions, product_questions } = readJson("evals", "retrieval.json");
  const baseline = readJson("evals", "baseline.json")[kind];

  // passages of each set, embedded once
  const passages = { standard: [], strict: [] };
  for (const set of Object.keys(passages)) {
    const folder = path.join(root, "data", "policies", set);
    for (const document of fs.readdirSync(folder).filter((f) => f.endsWith(".md")).sort()) {
      const rules = splitRules(fs.readFileSync(path.join(folder, document), "utf8"));
      const vectors = await embed(rules.map((r) => r.content));
      rules.forEach((rule, i) => passages[set].push({ document, line: rule.line, vector: vectors[i] }));
    }
  }

  console.log(`Embedder: ${kind}   threshold: ${threshold}\n`);
  console.log("POLICY QUESTIONS (similarity of the best passage; the threshold decides if it is returned)");
  const rows = [];
  for (const q of questions) {
    const [vector] = await embed([q.question]);
    const ranked = passages[q.set]
      .map((p) => ({ document: p.document, line: p.line, similarity: cosine(vector, p.vector) }))
      .sort((a, b) => b.similarity - a.similarity);
    const hits = ranked.slice(0, MAX_RESULTS).filter((r) => r.similarity >= threshold);
    rows.push({ question: q, hits });
    const want = q.expect === "abstain" ? "abstain" : `${q.expect.document}:${q.expect.line}`;
    const got = hits.length === 0 ? "ABSTAINED" : hits.map((h) => `${h.document}:${h.line}`).join(", ");
    const top = ranked[0];
    console.log(
      `  ${q.id.padEnd(6)} best ${fmt(top.similarity)} (${top.document}:${top.line})  wanted ${want.padEnd(20)} got ${got}`,
    );
  }
  const policy = scorePolicies(rows);

  // products: meaning only, and meaning with words, side by side
  const products = await productDescriptions();
  const productVectors = await embed(products.map((p) => p.description));
  const meaningRows = [];
  const hybridRows = [];
  console.log("\nPRODUCT QUESTIONS (found in the top three: meaning alone | meaning with words)");
  for (const q of product_questions) {
    const [vector] = await embed([q.question]);
    const byMeaning = products
      .map((p, i) => ({ name: p.name, similarity: cosine(vector, productVectors[i]) }))
      .sort((a, b) => b.similarity - a.similarity)
      .filter((r) => r.similarity >= threshold)
      .slice(0, MAX_RESULTS);
    const words = q.question.toLowerCase().match(/[a-z0-9]+/g) ?? [];
    const byWords = products
      .filter((p) => words.every((w) => `${p.name} ${p.description}`.toLowerCase().match(/[a-z0-9]+/g).includes(w)))
      .map((p) => ({ name: p.name }));
    const merged = [...new Set([...byMeaning.map((r) => r.name), ...byWords.map((r) => r.name)])].slice(0, MAX_RESULTS);
    meaningRows.push({ question: q, names: byMeaning.map((r) => r.name) });
    hybridRows.push({ question: q, names: merged });
    const mark = (names) => (names.includes(q.expect) ? "found " : "missed");
    console.log(
      `  ${q.id.padEnd(7)} ${q.kind.padEnd(8)} ${q.question.padEnd(44)} ${mark(byMeaning.map((r) => r.name))} | ${mark(merged)}`,
    );
  }
  const meaning = scoreProducts(meaningRows);
  const hybrid = scoreProducts(hybridRows);

  const metrics = {
    foundInTopThree: policy.foundInTopThree,
    abstainedCorrectly: policy.abstainedCorrectly,
    productsFound: hybrid.productsFound,
  };
  console.log("\nRESULT");
  console.log(`  found in the top three : ${fmt(metrics.foundInTopThree)}   missed: ${policy.missed.join(", ") || "none"}`);
  console.log(`  abstained correctly    : ${fmt(metrics.abstainedCorrectly)}   answered wrongly: ${policy.wronglyAnswered.join(", ") || "none"}`);
  console.log(`  products, meaning only : ${fmt(meaning.productsFound)}`);
  console.log(`  products, with words   : ${fmt(hybrid.productsFound)}`);
  const worse = worseThan(metrics, baseline);
  if (worse.length > 0) {
    console.error(`\nWORSE THAN THE BASELINE (evals/baseline.json, ${kind}):\n  ${worse.join("\n  ")}`);
    process.exit(1);
  }
  console.log(`\nNo worse than the baseline for ${kind}. If the numbers are better, raise evals/baseline.json.`);
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
