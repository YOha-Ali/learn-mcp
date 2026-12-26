// A static check: every query that touches a company table must filter on the
// company id, or insert it. Row-level security would hide other companies'
// rows even if a query forgot the filter, so a forgotten filter does not leak
// today, and that is exactly why nothing else would notice. This check does.

const COMPANY_TABLES = [
  "categories",
  "customers",
  "products",
  "orders",
  "order_items",
  "policy_documents",
  "policy_passages",
  "app.imports",
  "app.import_rows",
  "app.reports",
];

const touchesCompanyTable = (sql: string) =>
  COMPANY_TABLES.some((t) => new RegExp(`\\b(from|join|into|update)\\s+${t}\\b`, "i").test(sql));

// "org_id = $1", or an insert that starts its values with $1
const scopesToCompany = (sql: string) =>
  /org_id\s*=\s*\$1\b|\(\s*\$1\s*,|select\s+\$1(::\w+)?\s*,/i.test(sql);

export function findUnscopedQueries(queries: Record<string, string>): string[] {
  return Object.entries(queries)
    .filter(([, sql]) => touchesCompanyTable(sql) && !scopesToCompany(sql))
    .map(([name]) => name);
}
