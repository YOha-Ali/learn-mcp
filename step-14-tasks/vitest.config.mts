import { builtinModules } from "node:module";
import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// Node's own modules (events, net, util/types, ...) are already available in a
// Worker, so the bundler must leave them alone instead of looking for files.
const nodeBuiltins = [...builtinModules, ...builtinModules.map((name) => `node:${name}`)];

// Once cloudflare.config.ts has a Hyperdrive binding, the test runner wants a local
// address for it. The tests never use it (they set their own database), so a
// placeholder is enough.
process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE ??= "postgresql://unused:unused@127.0.0.1:5432/unused";

process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE_ENTERPRISE ??= "postgresql://unused:unused@127.0.0.1:5432/unused";

export default defineConfig({
  plugins: [
    cloudflareTest({
      config: true,
      // Unit tests and CI must need no network and no Cloudflare login, so the
      // AI binding is simulated, never called for real.
      remoteBindings: false,
    }),
  ],
  test: {
    include: ["test/**/*.spec.ts"],
    // The database tests wipe and rebuild the same Neon test branch, so two
    // test files must never run at the same moment.
    fileParallelism: false,
    // pg logs this when a finished connection closes; it is not a failure.
    onConsoleLog: (log) => (log.includes("This socket has been closed") ? false : undefined),
    // Each tool call opens its own connection to Neon over the network, so a
    // test that makes ten calls takes seconds, not milliseconds.
    testTimeout: 180_000,
    hookTimeout: 180_000,
    // pg is a CommonJS library. The Workers test runner cannot load it as it is
    // ("Module not found: ./client"), so Vite bundles it first. The deployed
    // Worker is bundled by cf (the Vite plugin) and does not need this.
    deps: {
      optimizer: {
        ssr: {
          enabled: true,
          include: ["pg"],
          rolldownOptions: { external: nodeBuiltins },
          esbuildOptions: { external: nodeBuiltins },
        },
      },
    },
  },
});
