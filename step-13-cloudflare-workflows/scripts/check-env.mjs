// Checks .dev.vars without printing any password or key: for each database URL
// it shows only the host and database name, and it warns about the usual mistakes.
//
//   node scripts/check-env.mjs
import { readFileSync } from "node:fs";

const vars = Object.fromEntries(
  readFileSync(".dev.vars", "utf8")
    .split(/\r?\n/)
    .filter((l) => l.includes("=") && !l.startsWith("#"))
    .map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]),
);

let problems = 0;
const say = (ok, text) => {
  console.log(`${ok ? "ok     " : "PROBLEM"} ${text}`);
  if (!ok) problems++;
};

const hosts = {};
for (const key of ["OWNER_DATABASE_URL", "TEST_DATABASE_URL", "ENTERPRISE_DATABASE_URL"]) {
  try {
    const u = new URL(vars[key]);
    hosts[key] = `${u.hostname}/${u.pathname.slice(1)}`;
    console.log(`       ${key}: host ${u.hostname}, database ${u.pathname.slice(1)}`);
    say(!u.hostname.includes("-pooler"), `${key} has no "-pooler" in the host`);
  } catch {
    say(false, `${key} is missing or is not a connection string`);
  }
}
say(hosts.OWNER_DATABASE_URL !== hosts.TEST_DATABASE_URL, "OWNER and TEST are different (the tests wipe TEST)");
say(Boolean(vars.CONNECTOR_PASSWORD) && !vars.CONNECTOR_PASSWORD.startsWith("replace"), "CONNECTOR_PASSWORD is set");
const secret = vars.BETTER_AUTH_SECRET ?? "";
say(secret.length >= 32 && !secret.startsWith("replace"), `BETTER_AUTH_SECRET is set (${secret.length} characters)`);
console.log(problems === 0 ? "\nAll good." : `\n${problems} problem(s) to fix in .dev.vars.`);
process.exit(problems === 0 ? 0 : 1);
