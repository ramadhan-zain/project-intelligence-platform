import { defineConfig } from "vitest/config";

// Component tests of the web app (T-070): jsdom, `@/` → src, workspace packages from source.
export default defineConfig({
  resolve: {
    conditions: ["source"],
    alias: { "@/": new URL("./src/", import.meta.url).pathname },
  },
  oxc: { jsx: { runtime: "automatic" } },
  test: {
    environment: "jsdom",
    include: ["tests/**/*.test.tsx"],
  },
});
