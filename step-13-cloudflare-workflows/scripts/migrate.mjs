// Applies the numbered SQL files in db/migrations/ in order and records which
// ones ran in a table called schema_migrations, so each file runs only once.
//
//   node scripts/migrate.mjs                      uses OWNER_DATABASE_URL (the owner role on your branch)
//   node scripts/migrate.mjs --var PROD_DATABASE_URL   uses another variable
//
// The connection string is read from the environment or from .dev.vars. It is
// never printed: only the host name is shown, so you can see which branch it is.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export function readVar(name) {
  if (process.env[name]) return process.env[name];
  const file = path.join(root, ".dev.vars");
  if (!fs.existsSync(file)) return undefined;
  for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Za-z0-9_]+)\s*=\s*(.*)\s*$/);
    if (match && match[1] === name) return match[2].replace(/^["']|["']$/g, "");
  }
  return undefined;
}

export function connectionFor(varName) {
  const url = readVar(varName);
  if (!url || url.includes("PASTE_YOUR")) {
    throw new Error(`${varName} is not set. Put the Neon connection string in .dev.vars.`);
  }
  return url;
}

async function main() {
  const flag = process.argv.indexOf("--var");
  const varName = flag > -1 ? process.argv[flag + 1] : "OWNER_DATABASE_URL";
  const url = connectionFor(varName);
  console.log(`Applying migrations to host ${new URL(url).host} (from ${varName})`);

  const client = new pg.Client({ connectionString: url });
  client.on("error", (error) => console.error("postgres client error:", error.message));
  await client.connect();
  try {
    await client.query(
      "create table if not exists schema_migrations (name text primary key, applied_at timestamptz not null default now())",
    );
    const done = new Set((await client.query("select name from schema_migrations")).rows.map((r) => r.name));
    const dir = path.join(root, "db", "migrations");
    const files = fs.readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();
    let applied = 0;
    for (const file of files) {
      if (done.has(file)) {
        console.log(`  skip   ${file} (already applied)`);
        continue;
      }
      const sql = fs.readFileSync(path.join(dir, file), "utf8");
      await client.query("begin");
      try {
        await client.query(sql);
        await client.query("insert into schema_migrations (name) values ($1)", [file]);
        await client.query("commit");
        console.log(`  applied ${file}`);
        applied++;
      } catch (error) {
        await client.query("rollback");
        throw new Error(`${file} failed and was rolled back: ${error.message}`);
      }
    }
    console.log(applied === 0 ? "Nothing to apply." : `Done: ${applied} migration(s) applied.`);
  } finally {
    await client.end();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
