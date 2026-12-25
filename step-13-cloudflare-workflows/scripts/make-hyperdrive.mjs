// Makes the Hyperdrive config for the step's database, as the restricted
// connector role (never the owner), from the connection string in .dev.vars.
//
//   node scripts/make-hyperdrive.mjs main            writes hyperdrive-main.json
//   node scripts/make-hyperdrive.mjs enterprise      writes hyperdrive-enterprise.json
//   add --create to also create it in Cloudflare (prints the new config's id)
//
// The JSON holds the connector password, so it is git-ignored. Delete it after use.
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const which = process.argv[2];
if (which !== "main" && which !== "enterprise") throw new Error('Say which one: "main" or "enterprise"');
const vars = Object.fromEntries(readFileSync(".dev.vars", "utf8").split(/\r?\n/).filter((l) => l.includes("=") && !l.startsWith("#")).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
const key = which === "enterprise" ? "ENTERPRISE_DATABASE_URL" : "OWNER_DATABASE_URL";
const u = new URL(vars[key]);
if (u.hostname.includes("-pooler")) throw new Error("Remove -pooler from the host in .dev.vars");
const file = `hyperdrive-${which}.json`;
const config = {
  name: `learn-mcp-step-13-${which}`,
  origin: { scheme: "postgres", host: u.hostname, port: 5432, database: u.pathname.slice(1), user: "stockroom_connector", password: vars.CONNECTOR_PASSWORD },
  // Query caching must stay off: a cached answer could cross companies.
  caching: { disabled: true },
};
writeFileSync(file, JSON.stringify(config, null, 2));
console.log(`Wrote ${file} for host ${u.hostname}, database ${u.pathname.slice(1)}`);

if (process.argv.includes("--create")) {
  // Runs the project's own cf with the JSON as one argument. Going through a
  // shell (PowerShell, cmd) would mangle the quotes inside the JSON.
  const cf = join(process.cwd(), "node_modules", "cf", "bin", "cf");
  const run = spawnSync(process.execPath, [cf, "hyperdrive", "create", "--body", JSON.stringify(config)], { stdio: "inherit" });
  if (run.status !== 0) process.exit(run.status ?? 1);
}
