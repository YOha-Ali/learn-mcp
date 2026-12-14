import { env } from "cloudflare:workers";
import { cimd } from "@better-auth/cimd";
import { mcp } from "@better-auth/mcp";
import { betterAuth } from "better-auth";
import { jwt, organization } from "better-auth/plugins";
import { fetchClientMetadataResource } from "./cimd-fetch";
import { currentRole } from "./tenant";

// The address clients call. Access tokens are issued for exactly this
// resource, and /mcp rejects a token that was made for anything else.
export const MCP_RESOURCE = `${env.BETTER_AUTH_URL}/mcp`;

// The access token carries the company the person chose when they connected,
// under this claim name. Better Auth 1.7 does not add it on its own, so
// customAccessTokenClaims below puts it there.
export const ORG_CLAIM = `${env.BETTER_AUTH_URL}/org`;

function createAuth() {
  return betterAuth({
    baseURL: env.BETTER_AUTH_URL,
    // BETTER_AUTH_SECRET is read from the environment (a Wrangler secret when
    // deployed, .dev.vars locally). It is never written in code.
    database: env.AUTH_DB,
    emailAndPassword: { enabled: true, autoSignIn: true, minPasswordLength: 10 },
    // Block the JWT plugin's session-token route: a session JWT shares the
    // access tokens' signing key and must never be accepted by /mcp.
    disabledPaths: ["/token"],
    advanced: { ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] } },

    databaseHooks: {
      user: {
        create: {
          // Every new user gets a personal company and owns it. Annotating the
          // return type keeps TypeScript from looping on `getAuth` below.
          after: async (user): Promise<void> => {
            await getAuth().api.createOrganization({
              body: {
                name: `${user.name || user.email}'s company`,
                slug: `personal-${user.id.toLowerCase()}`,
                userId: user.id,
              },
            });
          },
        },
      },
    },

    plugins: [
      jwt({ disableSettingJwtHeader: true }),
      organization(),
      // mcp() is the OAuth server. Do not also add oauthProvider().
      mcp({
        loginPage: "/sign-in",
        consentPage: "/consent",
        resource: MCP_RESOURCE,
        // referenceId is the company picked in the post-login step. If the
        // person has since left that company, no token is issued at all.
        customAccessTokenClaims: async ({ user, referenceId }) => {
          // A token with no person behind it (client credentials) has no company.
          if (!referenceId || !user) return {};
          if ((await currentRole(referenceId, user.id)) === null) {
            throw new Error("You are no longer a member of that company.");
          }
          return { [ORG_CLAIM]: referenceId };
        },
        // After sign-in and before consent, the person picks which company this
        // connection is for. The choice is stored with the consent and comes
        // back inside the access token as the reference_id claim.
        postLogin: {
          page: "/select-company",
          shouldRedirect: async ({ user, session }) => {
            const active = (session as { activeOrganizationId?: string | null }).activeOrganizationId;
            if (!active) return true;
            return (await currentRole(active, user.id)) === null;
          },
          consentReferenceId: async ({ user, session }) => {
            const active = (session as { activeOrganizationId?: string | null }).activeOrganizationId;
            if (!active || (await currentRole(active, user.id)) === null) {
              throw new Error("Choose one of your companies before connecting.");
            }
            return active;
          },
        },
      }),
      // How Claude and ChatGPT identify themselves: a URL that points to a
      // document describing the app (Client ID Metadata Document).
      cimd({ fetchClientMetadataResource, metadataProfile: "mcp-2026-07-28" }),
    ],
  });
}

let instance: ReturnType<typeof createAuth> | undefined;

// Built on first use, not when the module loads, so importing this file
// never touches the database.
export function getAuth() {
  instance ??= createAuth();
  return instance;
}
