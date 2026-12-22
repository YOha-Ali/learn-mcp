import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

// The Worker itself needs only BETTER_AUTH_SECRET. The database URLs and the
// connector password are used by the tests and the migration scripts on your
// machine, so they are declared only when the tests run (mode "test") and are
// never required by a deploy. EMBEDDER switches the tests to the test embedder.
export default defineConfig(({ mode }) => ({
  worker: {
    name: "learn-mcp-step-10",
    compatibilityDate: "2026-12-20",
    entrypoint,
    previewUrls: false,
    env: {
      BETTER_AUTH_URL: bindings.text("https://learn-mcp-step-10.yoha.workers.dev"),
      BETTER_AUTH_SECRET: bindings.secret(),
      // Step 10 has its OWN resources, never step 9's: step 9 must keep working
      // while it is graded.
      AUTH_DB: bindings.d1({ name: "learn-mcp-step-10-auth", id: "fb25b9e7-f8ec-4198-8167-abc9ac7ded59" }),
      HYPERDRIVE: bindings.hyperdrive({ id: "0516184b28964696928f0f75dc03ff4a" }),
      HYPERDRIVE_ENTERPRISE: bindings.hyperdrive({ id: "ee3e3f44259643aab320186921373c0f" }),
      SETTINGS_KV: bindings.kv({ id: "c9753425da094fdebeabc6f3857b32a4" }),
      // Workers AI: the bge-m3 model that turns text into 1,024 numbers.
      AI: bindings.ai(),
      ...(mode === "test"
        ? {
            OWNER_DATABASE_URL: bindings.secret(),
            TEST_DATABASE_URL: bindings.secret(),
            ENTERPRISE_DATABASE_URL: bindings.secret(),
            CONNECTOR_PASSWORD: bindings.secret(),
            // Unit tests and CI use a deterministic embedder, not the network.
            EMBEDDER: bindings.text("test"),
          }
        : {}),
    },
  },
}));
