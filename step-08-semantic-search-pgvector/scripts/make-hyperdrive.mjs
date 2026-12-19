import { readFileSync, writeFileSync } from "node:fs";
const which = process.argv[2];
const vars = Object.fromEntries(readFileSync(".dev.vars", "utf8").split(/\r?\n/).filter((l) => l.includes("=") && !l.startsWith("#")).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
const key = which === "enterprise" ? "ENTERPRISE_DATABASE_URL" : "OWNER_DATABASE_URL";
const u = new URL(vars[key]);
if (u.hostname.includes("-pooler")) throw new Error("Remove -pooler from the host in .dev.vars");
const file = `hyperdrive-${which}.json`;
writeFileSync(file, JSON.stringify({
  name: `learn-mcp-step-08-${which}`,
  origin: { scheme: "postgres", host: u.hostname, port: 5432, database: u.pathname.slice(1), user: "stockroom_connector", password: vars.CONNECTOR_PASSWORD },
  caching: { disabled: true },
}, null, 2));
console.log(`Wrote ${file} for host ${u.hostname}, database ${u.pathname.slice(1)}`);
