/** Architecture rules (NFR-3, NFR-11, BR-001); T-103: no LLM on sync, T-107: providers behind adapters. */
module.exports = {
  forbidden: [
    {
      name: "web-no-db",
      comment: "apps/web talks to the API only; it never imports packages/db.",
      severity: "error",
      from: { path: "^apps/web" },
      // Also the bare name: apps/web does not depend on @pip/db, so such an import does not resolve.
      to: { path: "^(packages/db/|@pip/db(/|$))" },
    },
    {
      name: "domain-is-pure",
      comment: "packages/domain has no I/O dependencies.",
      severity: "error",
      from: { path: "^packages/domain/src" },
      to: { path: "^(packages/db|apps/)|node_modules/(postgres|ioredis|bullmq|fastify)" },
    },
    {
      name: "db-postgres-only",
      comment: "PostgreSQL is the only store of record; packages/db never touches Redis (NFR-2).",
      severity: "error",
      from: { path: "^packages/db" },
      to: { path: "node_modules/(ioredis|redis|bullmq)" },
    },
    {
      name: "providers-behind-adapters",
      comment:
        "External provider SDKs (Git hosts, task and documentation tools, LLMs) are imported only under a " +
        "providers/ or adapters/ folder, so the core never depends on one provider (NFR-11, BR-001). " +
        "The path also matches an import that does not resolve, so the rule holds before a package is installed.",
      severity: "error",
      from: { path: "^(apps|packages)/", pathNot: "/(providers|adapters)/" },
      to: {
        path:
          "(^|node_modules/)(@octokit|octokit|@gitbeaker|@linear/sdk|jira-client|jira\\.js|@atlassian|" +
          "@notionhq|@anthropic-ai/sdk|openai|@google/genai|@google/generative-ai|@mistralai|cohere-ai|ollama)(/|$)",
      },
    },
    {
      name: "no-llm-on-sync",
      comment:
        "Ordinary Git and task synchronization makes no LLM calls (NFR-3, AC-18, T-103): the sync path (the " +
        "worker's processors, sync and adapters, and packages/domain and packages/db) never imports an LLM SDK " +
        "or a first-party llm/ module. AI output is derived work done elsewhere (T-090).",
      severity: "error",
      from: { path: "^(apps/worker/src/(processors|sync|adapters)|packages/(domain|db)/src)/" },
      to: {
        path:
          "(^|node_modules/)(@anthropic-ai|openai|@google/genai|@google/generative-ai|@mistralai|cohere-ai|" +
          "ollama|@ai-sdk|ai|langchain|@langchain)(/|$)|(^|/)llm(/|\\.[cm]?[jt]s$|$)",
      },
    },
    {
      name: "no-circular",
      severity: "error",
      from: {},
      to: { circular: true },
    },
  ],
  options: {
    doNotFollow: { path: "node_modules" },
    exclude: { path: "(\\.next|dist|coverage)/" },
    tsPreCompilationDeps: true,
    enhancedResolveOptions: { conditionNames: ["source", "import", "default"] },
  },
};
