import type { NextConfig } from "next";

// In Docker, Caddy sends `/api/*` to the API (infra/caddy/Caddyfile). `next dev` on the host has no proxy in
// front, so it forwards `/api/*` itself; the browser always calls the API on its own origin (T-070).
const apiOrigin = process.env.API_ORIGIN ?? "http://localhost:3001";

const config: NextConfig = {
  output: "standalone",
  outputFileTracingRoot: new URL("../..", import.meta.url).pathname,
  poweredByHeader: false,
  async rewrites() {
    if (process.env.NODE_ENV === "production") return [];
    return [{ source: "/api/:path*", destination: `${apiOrigin}/api/:path*` }];
  },
};

export default config;
