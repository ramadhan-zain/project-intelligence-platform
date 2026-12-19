// pnpm hooks (T-110). better-auth declares optional peers for every framework it supports; pnpm resolves them
// from the workspace (Next.js and React of apps/web, vitest, drizzle-kit), so they shipped in the API image
// (~500 MB). The API uses only better-auth's core and its Drizzle adapter, so those peers are dropped.
const UNUSED_BETTER_AUTH_PEERS = ["next", "react", "react-dom", "vitest", "drizzle-kit"];

module.exports = {
  hooks: {
    readPackage(pkg) {
      if (pkg.name === "better-auth") {
        for (const name of UNUSED_BETTER_AUTH_PEERS) {
          if (pkg.peerDependencies) delete pkg.peerDependencies[name];
          if (pkg.peerDependenciesMeta) delete pkg.peerDependenciesMeta[name];
        }
      }
      return pkg;
    },
  },
};
