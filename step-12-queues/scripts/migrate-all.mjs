// Applies pending migrations to EVERY tenant database, in one run. Add a line
// here for each new dedicated database.
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const DATABASES = ["OWNER_DATABASE_URL", "ENTERPRISE_DATABASE_URL"];
const migrate = fileURLToPath(new URL("./migrate.mjs", import.meta.url));

for (const name of DATABASES) {
  execFileSync(process.execPath, [migrate, "--var", name], { stdio: "inherit" });
}
console.log(`All ${DATABASES.length} tenant databases are up to date.`);
