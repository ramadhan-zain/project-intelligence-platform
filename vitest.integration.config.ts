import { defineConfig } from "vitest/config";

// Integration tests run against infra/docker-compose.test.yml (make test-integration).
export default defineConfig({
  resolve: { conditions: ["source"] },
  ssr: { resolve: { conditions: ["source"] } },
  test: {
    include: ["tests/integration/**/*.test.ts"],
    globalSetup: ["tests/integration/setup.ts"],
    testTimeout: 30_000,
    hookTimeout: 60_000,
    fileParallelism: false,
    // The MCP client's dependencies publish a `source` export of raw TypeScript, which Node will not load from
    // node_modules: Vite transforms them instead (T-063).
    server: { deps: { inline: ["@modelcontextprotocol/sdk", "eventsource-parser", "eventsource"] } },
  },
});
