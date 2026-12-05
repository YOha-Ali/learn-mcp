# Step 00: Readiness Check Notes

## Tool versions

| Tool | Version |
| --- | --- |
| node | v24.18.0 |
| npm | 11.16.0 |
| git | 2.51.0.windows.2 |
| wrangler | 4.169.1 |

Node.js is version 24 or later, as the bootcamp requires.

## The seven checks

| Check | Passed? | What I read |
| --- | --- | --- |
| 1. Git and GitHub | Passed | Reviewed the NOTES.md diff, committed to main as "step-00: readiness check", created the step-00-done tag, pushed origin and verified the tag on my GitHub fork. |
| 2. The terminal | Passed | Ran node, npm, git and npx wrangler version checks (all printed a version; Wrangler was downloaded by npx on the first run). Set STOCKROOM_ENV in PowerShell and read it back as dev. In a new window it was empty, because the variable exists only in the session where it was set and is not saved. |
| 3. Reading TypeScript | Passed | Read the checkStock function without running it. A quantity of 2.5 fails the int() rule, so it returns { ok: false, message: "sku and a positive whole quantity are required" } before any request is sent (I first called this a validation error, but safeParse returns a result and the function returns an object; it does not throw). await waits for the fetch promise. A 404 returns { ok: false, message: "Stock service answered 404" }. With 2 on hand and 3 requested it returns { ok: false, message: "2 on hand" }. |
| 4. HTTP, JSON and APIs | Passed | Ran curl.exe -i against the GitHub API for panaversity/learn-mcp. Found status 200, content-type application/json; charset=utf-8, and default_branch main. A repo that does not exist gives 404 Not Found. Learned that an Authorization: Bearer header carries the key and the key belongs in an environment variable, not in code. |
| 5. SQL basics | Passed | Predicted the JOIN, WHERE and GROUP BY query result: one row, Karachi Foods with 500. WHERE removes order 12 (total 50) before grouping, so Lahore Traders does not appear. customers.id is the primary key and orders.customer_id is the foreign key. |
| 6. Keeping secrets safe | Passed | Found the .gitignore lines .dev.vars, .dev.vars.* and !.dev.vars.example. NEON_URL is read locally from .dev.vars and set in production with wrangler secret put NEON_URL. If a real key is pushed to a public fork, rotate it first (revoke the old key, make a new one), because deleting the commit does not undo a copy. |
| 7. Working with Claude in a Claude project | Passed | Set up the Claude project and ran the deployment model test and the permissions review. The first permission test was only partly successful because one command ran without my prior approval. I repeated the permission test in a fresh thread and marked it Passed once it was complete. |
