import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

// The Worker itself needs only BETTER_AUTH_SECRET. The database URLs and the
// connector password are used by the tests and the migration scripts on your
// machine, so they are declared only when the tests run (mode "test") and are
// never required by a deploy. EMBEDDER switches the tests to the test embedder.
export default defineConfig(({ mode }) => ({
  worker: {
    name: "learn-mcp-step-09",
    compatibilityDate: "2026-12-19",
    entrypoint,
    previewUrls: false,
    env: {
      BETTER_AUTH_URL: bindings.text("https://learn-mcp-step-09.yoha.workers.dev"),
      BETTER_AUTH_SECRET: bindings.secret(),
      // Step 9 has its OWN resources, never step 8's: step 8 must keep working
      // while it is graded.
      AUTH_DB: bindings.d1({ name: "learn-mcp-step-09-auth", id: "435f22f2-1fe4-411b-9d4b-cb52c1e4b3a1" }),
      HYPERDRIVE: bindings.hyperdrive({ id: "e444a8ad539542b7a74a91b189b0483d" }),
      HYPERDRIVE_ENTERPRISE: bindings.hyperdrive({ id: "a111bf517218478c9edfcdf6016fc247" }),
      SETTINGS_KV: bindings.kv({ id: "b7596b84f6ab47af8d21fa8c8ba0de27" }),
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
