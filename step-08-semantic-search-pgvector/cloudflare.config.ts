import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

// The Worker itself needs only BETTER_AUTH_SECRET. The database URLs and the
// connector password are used by the tests and the migration scripts on your
// machine, so they are declared only when the tests run (mode "test") and are
// never required by a deploy. EMBEDDER switches the tests to the test embedder.
export default defineConfig(({ mode }) => ({
  worker: {
    name: "learn-mcp-step-08",
    compatibilityDate: "2026-12-15",
    entrypoint,
    previewUrls: false,
    env: {
      BETTER_AUTH_URL: bindings.text("https://learn-mcp-step-08.yoha.workers.dev"),
      BETTER_AUTH_SECRET: bindings.secret(),
      AUTH_DB: bindings.d1({ name: "learn-mcp-step-08-auth", id: "308bc1ad-76af-4a3f-9d56-d229345f6782" }),
      HYPERDRIVE: bindings.hyperdrive({ id: "79ffc84f7f8b4c55824469590ec303e9" }),
      HYPERDRIVE_ENTERPRISE: bindings.hyperdrive({ id: "c192be1e98654c77bb725ec50ed671b7" }),
      SETTINGS_KV: bindings.kv({ id: "c4962091ee5446e1ab992845106f7e65" }),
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
