import { builtinModules } from "node:module";
import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// Node's own modules (events, net, util/types, ...) are already available in a
// Worker, so the bundler must leave them alone instead of looking for files.
const nodeBuiltins = [...builtinModules, ...builtinModules.map((name) => `node:${name}`)];

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
    }),
  ],
  test: {
    include: ["test/**/*.spec.ts"],
    // Each tool call opens its own connection to Neon over the network, so a
    // test that makes ten calls takes seconds, not milliseconds.
    testTimeout: 60_000,
    hookTimeout: 180_000,
    // pg is a CommonJS library. The Workers test runner cannot load it as it is
    // ("Module not found: ./client"), so Vite bundles it first. The deployed
    // Worker is bundled by wrangler and does not need this.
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
