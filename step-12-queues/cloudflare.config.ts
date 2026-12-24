import { bindings, defineConfig, exports, triggers } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

// The Worker itself needs only BETTER_AUTH_SECRET. The database URLs and the
// connector password are used by the tests and the migration scripts on your
// machine, so they are declared only when the tests run (mode "test") and are
// never required by a deploy. EMBEDDER switches the tests to the test embedder.
export default defineConfig(({ mode }) => ({
  worker: {
    name: "learn-mcp-step-12",
    compatibilityDate: "2026-12-23",
    entrypoint,
    previewUrls: false,
    // The Durable Object class UserState (src/user-state.ts), one object per
    // person, with SQLite storage.
    exports: {
      UserState: exports.durableObject({ storage: "sqlite" }),
    },
    // The same Worker that serves /mcp consumes both queues (step 12).
    triggers: [
      // The import queue. One message holds up to 50 rows.
      //   maxBatchSize 5     at most 5 messages (250 rows) per run
      //   maxBatchTimeout 2  wait at most 2 seconds for a batch to fill
      //   maxRetries 3       after 3 failed retries the message is dead-lettered
      //   retryDelay 30      seconds between tries, so a sleeping database can wake
      //   maxConcurrency 2   at most 2 consumers at once, gentle on the database
      triggers.queue({
        name: "learn-mcp-step-12-order-imports",
        deadLetterQueue: "learn-mcp-step-12-order-imports-dlq",
        maxBatchSize: 5,
        maxBatchTimeout: 2,
        maxRetries: 3,
        retryDelay: 30,
        maxConcurrency: 2,
      }),
      // The dead-letter queue: marks rows that ran out of tries as failed, so
      // an import always finishes.
      triggers.queue({
        name: "learn-mcp-step-12-order-imports-dlq",
        maxBatchSize: 5,
        maxBatchTimeout: 5,
        maxRetries: 10,
        retryDelay: 300,
      }),
    ],
    env: {
      BETTER_AUTH_URL: bindings.text("https://learn-mcp-step-12.yoha.workers.dev"),
      BETTER_AUTH_SECRET: bindings.secret(),
      // Step 12 has its own sign-in database, KV and queues, so earlier steps
      // keep working while they are graded.
      AUTH_DB: bindings.d1({ name: "learn-mcp-step-12-auth", id: "08f98ee3-9362-4c35-ba86-2a52be22130c" }),
      // The account is at its limit of 10 Hyperdrive configs, so this step
      // shares step 11's database (its Neon branch) and the enterprise database,
      // through the same two configs, with query caching off. Migration 0014
      // only adds tables, so the earlier steps are not affected by it.
      HYPERDRIVE: bindings.hyperdrive({ id: "9c861ac8e1c74c4ca7cf4da67fda7829" }),
      HYPERDRIVE_ENTERPRISE: bindings.hyperdrive({ id: "ee3e3f44259643aab320186921373c0f" }),
      SETTINGS_KV: bindings.kv({ id: "4395ed45bbb44433b203040ffd43bae2" }),
      // The producer side of the import queue: bulk_import_orders sends to it.
      ORDER_IMPORTS: bindings.queue({ name: "learn-mcp-step-12-order-imports" }),
      // Each person's own Durable Object (draft order and rate limit).
      USER_STATE: bindings.durableObject({ worker: "learn-mcp-step-12", exportName: "UserState" }),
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
