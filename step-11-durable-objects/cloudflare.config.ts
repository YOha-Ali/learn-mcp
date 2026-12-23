import { bindings, defineConfig, exports } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

// The Worker itself needs only BETTER_AUTH_SECRET. The database URLs and the
// connector password are used by the tests and the migration scripts on your
// machine, so they are declared only when the tests run (mode "test") and are
// never required by a deploy. EMBEDDER switches the tests to the test embedder.
export default defineConfig(({ mode }) => ({
  worker: {
    name: "learn-mcp-step-11",
    compatibilityDate: "2026-12-22",
    entrypoint,
    previewUrls: false,
    // The Durable Object class UserState (src/user-state.ts), one object per
    // person, with SQLite storage.
    exports: {
      UserState: exports.durableObject({ storage: "sqlite" }),
    },
    env: {
      BETTER_AUTH_URL: bindings.text("https://learn-mcp-step-11.yoha.workers.dev"),
      BETTER_AUTH_SECRET: bindings.secret(),
      // Step 11 has its OWN resources, never step 10's: step 10 must keep working
      // while it is graded.
      AUTH_DB: bindings.d1({ name: "learn-mcp-step-11-auth", id: "f150959b-094b-41d6-aaa5-f9f4f245b352" }),
      HYPERDRIVE: bindings.hyperdrive({ id: "9c861ac8e1c74c4ca7cf4da67fda7829" }),
      // The account is at its limit of 10 Hyperdrive configs, so this step reuses
      // step 10's enterprise config. It points at the same enterprise database
      // (nothing in this step changes that database), with query caching off.
      HYPERDRIVE_ENTERPRISE: bindings.hyperdrive({ id: "ee3e3f44259643aab320186921373c0f" }),
      SETTINGS_KV: bindings.kv({ id: "c68648fe0c6146b186fb10c5614a1a30" }),
      // Each person's own Durable Object (draft order and rate limit). It is
      // this Worker's own class, so the binding names this Worker.
      USER_STATE: bindings.durableObject({ worker: "learn-mcp-step-11", exportName: "UserState" }),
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
