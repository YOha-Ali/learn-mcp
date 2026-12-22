// Shows how Postgres runs a search by meaning, with and without the HNSW index.
//
//   npm run explain -- --org <company id> [--var ENTERPRISE_DATABASE_URL]
//
// It borrows a stored passage's own embedding as the "question", so it needs no
// network and no token, and shows whether the plan uses the HNSW index.
import pg from "pg";
import { SEARCH_PASSAGES, vectorLiteral } from "../src/retrieval-core.ts";
import { connectionFor } from "./migrate.mjs";

const args = process.argv.slice(2);
const get = (flag, fallback) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : fallback);

async function main() {
  const org = get("--org");
  if (!org || !/^[A-Za-z0-9_-]{1,64}$/.test(org)) throw new Error("Usage: npm run explain -- --org <company id> [--var NAME]");
  const varName = get("--var", "OWNER_DATABASE_URL");
  const url = connectionFor(varName);
  console.log(`Host ${new URL(url).host} (from ${varName})\n`);
  const client = new pg.Client({ connectionString: url });
  client.on("error", () => undefined);
  await client.connect();
  try {
    await client.query("begin");
    await client.query("select set_config('app.tenant_id', $1, true)", [org]);
    const sample = (await client.query("select embedding::text as v from policy_passages where org_id = $1 limit 1", [org])).rows[0];
    if (!sample) throw new Error("This company has no passages yet. Run npm run embed first.");
    const count = (await client.query("select count(*)::int as n from policy_passages where org_id = $1", [org])).rows[0].n;
    console.log(`The company has ${count} passages.\n`);
    // The plan, with the long question vector shortened so it can be read.
    const { rows } = await client.query(`explain (analyze, costs off) ${SEARCH_PASSAGES}`, [org, sample.v]);
    console.log("What the planner does for a search (the question vector is shortened):");
    for (const row of rows) console.log("  " + row["QUERY PLAN"].replace(/'\[[^\]]*\]'::vector/g, "'[...]'::vector"));
    const uses = rows.some((r) => /policy_passages_embedding_idx/.test(r["QUERY PLAN"]));
    console.log(`\nUses the HNSW index: ${uses ? "yes" : "no"}`);
    const sizes = (
      await client.query(
        "select pg_size_pretty(pg_relation_size('policy_passages')) as table_size, pg_size_pretty(pg_relation_size('policy_passages_embedding_idx')) as index_size",
      )
    ).rows[0];
    console.log(`policy_passages (all companies): table ${sizes.table_size}, HNSW index ${sizes.index_size}`);
    console.log(
      "\nWith only a few dozen passages per company, comparing the question with every passage of the company is\n" +
        "exact and takes well under a millisecond, so the planner does not walk the index. Run this again when a\n" +
        "company has thousands of passages.",
    );
    await client.query("rollback");
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
