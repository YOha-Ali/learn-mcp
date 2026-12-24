import { env } from "cloudflare:workers";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { getAuth } from "./auth";
import { forTenant } from "./db";
import { limited } from "./limits";
import { ok, reply, unavailable } from "./replies";
import { playbookShape, PLAYBOOK_FIELD_MAX } from "./skills";
import { tenantKey, type TenantContext } from "./tenant";

// The company tools: which companies you belong to, the company's settings,
// and its members. Every one acts only on the company in the token.

const settingsShape = z.object({
  currency: z.string(),
  fiscal_year_start: z.number().int(),
  sales_threshold: z.number(),
});
type Settings = z.infer<typeof settingsShape>;

const DEFAULTS: Settings = { currency: "PKR", fiscal_year_start: 1, sales_threshold: 0 };
const COLUMNS = "currency, fiscal_year_start, sales_threshold::float8 as sales_threshold";
const CACHE_SECONDS = 300;
const INVITE_DAYS = 7;

export async function readSettings(caller: TenantContext): Promise<Settings> {
  const key = tenantKey(caller, "settings");
  const cached = settingsShape.safeParse(await env.SETTINGS_KV.get(key, "json"));
  if (cached.success) return cached.data;
  const { rows } = await forTenant(caller, (db) =>
    db.query(`select ${COLUMNS} from app.company_settings where org_id = $1`, [caller.orgId]),
  );
  const settings = (rows[0] as Settings | undefined) ?? DEFAULTS;
  await env.SETTINGS_KV.put(key, JSON.stringify(settings), { expirationTtl: CACHE_SECONDS });
  return settings;
}

const summary = (s: Settings) =>
  `Currency: ${s.currency}\nFiscal year starts in month: ${s.fiscal_year_start}\nSales threshold: ${s.sales_threshold}`;

const email = z
  .string()
  .trim()
  .toLowerCase()
  .max(200)
  .refine((v) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v), "Use a full email address");

const hasRole = (roles: string, role: string) => roles.split(",").some((r) => r.trim() === role);

export function registerCompanyTools(server: McpServer, caller: TenantContext) {
  server.registerTool(
    "list_my_companies",
    {
      annotations: { title: "List my companies", readOnlyHint: true, openWorldHint: false },
      description:
        "List the companies the signed-in person belongs to, with their role in each, and which one this connection is for. A connection works for one company only: to work in another, the user must disconnect the connector, connect again and choose that company. No tool can switch it.",
      inputSchema: z.object({}),
      outputSchema: z.object({
        companies: z.array(z.object({ name: z.string(), role: z.string(), current: z.boolean() })),
      }),
    },
    async () => {
      const { results } = await env.AUTH_DB.prepare(
        "SELECT o.id AS id, o.name AS name, m.role AS role FROM member m JOIN organization o ON o.id = m.organizationId WHERE m.userId = ?1 ORDER BY o.name",
      )
        .bind(caller.userId)
        .all<{ id: string; name: string; role: string }>();
      const companies = results.map((c) => ({ name: c.name, role: c.role, current: c.id === caller.orgId }));
      const lines = companies.map((c) => `${c.name} | ${c.role}${c.current ? " | current" : ""}`).join("\n");
      return ok(`${lines}\nTo work in another company, disconnect, connect again and choose it.`, { companies });
    },
  );

  server.registerTool(
    "get_company_settings",
    {
      annotations: { title: "Get company settings", readOnlyHint: true, openWorldHint: false },
      description:
        "Show this company's settings: its currency (the currency of every amount the other tools return), the month its fiscal year starts, and its sales threshold.",
      inputSchema: z.object({}),
      outputSchema: settingsShape,
    },
    async () => {
      try {
        const settings = await readSettings(caller);
        return ok(summary(settings), settings);
      } catch (error) {
        return unavailable(error);
      }
    },
  );

  server.registerTool(
    "update_company_settings",
    {
      annotations: {
        title: "Update company settings",
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
      description:
        "Change this company's currency, fiscal year start month or sales threshold. Only company admins and owners may use this. Give only the settings to change.",
      inputSchema: z.object({
        currency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/, "Use a three-letter code like PKR").optional(),
        fiscal_year_start: z.number().int().min(1).max(12).optional().describe("Month number, 1 to 12"),
        sales_threshold: z.number().min(0).max(1_000_000_000).optional(),
      }),
      outputSchema: settingsShape,
    },
    limited(caller, async ({ currency, fiscal_year_start, sales_threshold }) => {
      if (!caller.isAdmin) return reply("403: only company admins can change the company's settings.", true);
      if (currency === undefined && fiscal_year_start === undefined && sales_threshold === undefined) {
        return reply("Nothing to change. Give currency, fiscal_year_start or sales_threshold.", true);
      }
      try {
        const settings = await forTenant(
          caller,
          async (db) => {
            const { rows } = await db.query(
              `insert into app.company_settings as s (org_id, currency, fiscal_year_start, sales_threshold, updated_by)
               values ($1, coalesce($2, 'PKR'), coalesce($3::int, 1), coalesce($4::numeric, 0), $5)
               on conflict (org_id) do update set
                 currency = coalesce($2, s.currency),
                 fiscal_year_start = coalesce($3::int, s.fiscal_year_start),
                 sales_threshold = coalesce($4::numeric, s.sales_threshold),
                 updated_by = $5, updated_at = now()
               returning ${COLUMNS}`,
              [caller.orgId, currency ?? null, fiscal_year_start ?? null, sales_threshold ?? null, caller.userId],
            );
            return rows[0] as Settings;
          },
          { write: true },
        );
        await env.SETTINGS_KV.delete(tenantKey(caller, "settings"));
        return ok(`Saved.\n${summary(settings)}`, settings);
      } catch (error) {
        return unavailable(error);
      }
    }),
  );

  // The playbook text is stored as plain data and served only inside the
  // company-playbook skill, quoted (see src/skills.ts). Short limits keep it a
  // note, not a way to smuggle in a long prompt.
  const playbookText = z
    .string()
    .trim()
    .max(PLAYBOOK_FIELD_MAX, `At most ${PLAYBOOK_FIELD_MAX} characters`)
    .refine((v) => !v.includes("\u0000"), "Remove the null character");

  server.registerTool(
    "update_company_playbook",
    {
      annotations: {
        title: "Update company playbook",
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
      description:
        "Change this company's sales playbook, which is shown to the model in the company-playbook skill: sales targets, product terms and sign-off steps. Only company admins and owners may use this. Give only the fields to change; an empty string clears a field. Each field is plain text of up to 1,000 characters and is stored as data, not as instructions.",
      inputSchema: z.object({
        sales_targets: playbookText.optional().describe("What the company aims to sell, e.g. 'Monthly revenue of 2,000,000'"),
        product_terms: playbookText.optional().describe("Pricing and discount terms, e.g. 'Discounts above 10% need approval'"),
        sign_off_steps: playbookText.optional().describe("Who must approve what, e.g. 'Orders over 500,000 need the owner'"),
      }),
      outputSchema: playbookShape,
    },
    limited(caller, async ({ sales_targets, product_terms, sign_off_steps }) => {
      if (!caller.isAdmin) return reply("403: only company admins can change the company's playbook.", true);
      if (sales_targets === undefined && product_terms === undefined && sign_off_steps === undefined) {
        return reply("Nothing to change. Give sales_targets, product_terms or sign_off_steps.", true);
      }
      try {
        const playbook = await forTenant(
          caller,
          async (db) => {
            const { rows } = await db.query(
              `insert into app.company_playbook as p (org_id, sales_targets, product_terms, sign_off_steps, updated_by)
               values ($1, coalesce($2, ''), coalesce($3, ''), coalesce($4, ''), $5)
               on conflict (org_id) do update set
                 sales_targets = coalesce($2, p.sales_targets),
                 product_terms = coalesce($3, p.product_terms),
                 sign_off_steps = coalesce($4, p.sign_off_steps),
                 updated_by = $5, updated_at = now()
               returning sales_targets, product_terms, sign_off_steps`,
              [caller.orgId, sales_targets ?? null, product_terms ?? null, sign_off_steps ?? null, caller.userId],
            );
            return rows[0] as z.infer<typeof playbookShape>;
          },
          { write: true },
        );
        return ok("Saved. The company-playbook skill now shows the new text.", playbook);
      } catch (error) {
        return unavailable(error);
      }
    }),
  );

  server.registerTool(
    "invite_member",
    {
      annotations: {
        title: "Invite a member",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
      description:
        "Invite a person to this company by email, as member or admin. Only company admins and owners may use this. No email is sent: give the returned link to the person yourself.",
      inputSchema: z.object({ email, role: z.enum(["member", "admin"]).default("member") }),
      outputSchema: z.object({ email: z.string(), role: z.string(), accept_url: z.string() }),
    },
    limited(caller, async ({ email: invitee, role }) => {
      if (!caller.isAdmin) return reply("403: only company admins can invite members.", true);
      const existing = await env.AUTH_DB.prepare(
        'SELECT 1 FROM member m JOIN "user" u ON u.id = m.userId WHERE m.organizationId = ?1 AND lower(u.email) = ?2',
      )
        .bind(caller.orgId, invitee)
        .first();
      if (existing) return reply("That person is already a member of this company.", true);

      // Written through Better Auth's database adapter: the plugin's own
      // endpoints need a browser session, which a connector token is not.
      const { adapter } = await getAuth().$context;
      await adapter.deleteMany({
        model: "invitation",
        where: [
          { field: "organizationId", value: caller.orgId },
          { field: "email", value: invitee },
        ],
      });
      const invitation = await adapter.create<Record<string, unknown>, { id: string }>({
        model: "invitation",
        data: {
          organizationId: caller.orgId,
          email: invitee,
          role,
          status: "pending",
          expiresAt: new Date(Date.now() + INVITE_DAYS * 86_400_000),
          createdAt: new Date(),
          inviterId: caller.userId,
        },
      });
      const accept_url = `${env.BETTER_AUTH_URL}/accept-invitation?id=${encodeURIComponent(invitation.id)}`;
      return ok(`Invited ${invitee} as ${role}. Send them this link (valid ${INVITE_DAYS} days): ${accept_url}`, {
        email: invitee,
        role,
        accept_url,
      });
    }),
  );

  server.registerTool(
    "remove_member",
    {
      annotations: {
        title: "Remove a member",
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
      description:
        "Remove a person from this company by email. Their access ends on their next call. Only company admins and owners may use this, and only an owner can remove an owner. Use it only when the user clearly asks to remove that person.",
      inputSchema: z.object({ email }),
      outputSchema: z.object({ removed: z.string() }),
    },
    limited(caller, async ({ email: target }) => {
      if (!caller.isAdmin) return reply("403: only company admins can remove members.", true);
      const found = await env.AUTH_DB.prepare(
        'SELECT m.id AS id, m.userId AS userId, m.role AS role FROM member m JOIN "user" u ON u.id = m.userId WHERE m.organizationId = ?1 AND lower(u.email) = ?2',
      )
        .bind(caller.orgId, target)
        .first<{ id: string; userId: string; role: string }>();
      if (!found) return reply("No member of this company has that email.", true);
      if (found.userId === caller.userId) return reply("You cannot remove yourself.", true);
      if (hasRole(found.role, "owner") && !hasRole(caller.role, "owner")) {
        return reply("403: only an owner can remove an owner.", true);
      }
      const { adapter } = await getAuth().$context;
      await adapter.delete({
        model: "member",
        where: [
          { field: "id", value: found.id },
          { field: "organizationId", value: caller.orgId },
        ],
      });
      return ok(`Removed ${target} from this company.`, { removed: target });
    }),
  );
}
