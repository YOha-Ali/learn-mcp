// Loads one company's sales policies and product descriptions, with embeddings.
//
//   npm run embed -- --org <company id> --set standard
//   npm run embed -- --org <company id> --set strict --var ENTERPRISE_DATABASE_URL
//
//   --set      which folder of data/policies/ to load: standard or strict
//   --var      which connection string in .dev.vars (default OWNER_DATABASE_URL);
//              an enterprise company lives in its own database
//   --embedder real (default) or test
//
// It splits each document into one passage per numbered rule, embeds the
// passages with ONE model, and replaces the company's earlier copy of each
// document in a single transaction. Running it twice gives the same rows.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { embedProducts, fillDescriptions, replaceDocument, splitRules } from "../src/retrieval-core.ts";
import { embedderFor, embedderKindFrom } from "./embed-lib.mjs";
import { connectionFor } from "./migrate.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const get = (flag, fallback) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : fallback);

async function main() {
  const org = get("--org");
  const set = get("--set");
  const varName = get("--var", "OWNER_DATABASE_URL");
  if (!org || !/^[A-Za-z0-9_-]{1,64}$/.test(org) || !["standard", "strict"].includes(set ?? "")) {
    throw new Error("Usage: npm run embed -- --org <company id> --set standard|strict [--var ENTERPRISE_DATABASE_URL]");
  }
  const embed = embedderFor(embedderKindFrom(args));
  const folder = path.join(root, "data", "policies", set);
  const documents = fs.readdirSync(folder).filter((f) => f.endsWith(".md")).sort();

  const url = connectionFor(varName);
  console.log(`Loading the ${set} policies for company ${org} into host ${new URL(url).host} (from ${varName})`);

  // Embed first, so the transaction below never waits on the network.
  const prepared = [];
  for (const name of documents) {
    const rules = splitRules(fs.readFileSync(path.join(folder, name), "utf8"));
    prepared.push({ name, rules, vectors: await embed(rules.map((r) => r.content)) });
  }

  const client = new pg.Client({ connectionString: url });
  client.on("error", (error) => console.error("postgres client error:", error.message));
  await client.connect();
  try {
    await client.query("begin");
    await client.query("select set_config('app.tenant_id', $1, true)", [org]);
    for (const doc of prepared) {
      await replaceDocument(client, org, doc.name, doc.rules, doc.vectors);
      console.log(`  ${doc.name}: ${doc.rules.length} passages`);
    }
    await fillDescriptions(client, org);
    const products = await embedProducts(client, org, embed);
    console.log(`  products: ${products} descriptions embedded`);
    await client.query("commit");
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    await client.end();
  }
  console.log("Done.");
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
