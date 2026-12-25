// The MCP server (T-063, FR-8.1, OQ-020, OQ-143): Streamable HTTP at `/mcp`, stateless, each request authenticated
// by its API token (T-062), looked up every time, never cached (NFR-17). The read tools of the MCP tools contract
// call the API's context engine (T-060) in the caller's tenant scope and with their own project grants, through the
// same standing checks as the REST routes, so an agent sees exactly what its user may see. A tool the caller may not
// use answers a tool error (`isError`), never empty data. Writes: T-064.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import {
  ContextAmbiguousError,
  ContextForbiddenError,
  ContextNotFoundError,
  type ContextScope,
  documentById,
  documentByPath,
  projectOverview,
  projectRequirements,
  projectTasks,
  recentActivity,
  relatedEntities,
  repositoryContext,
  technicalDecisions,
} from "@pip/api/context";
import { HttpError } from "@pip/api/errors";
import { type Caller, requireProject } from "@pip/api/membership";
import {
  type ApiTokenScope,
  type HealthResponse,
  MCP_READ_TOOLS,
  MCP_TOOLS_CONTRACT_VERSION,
  type McpReadTool,
  type McpToolErrorCode,
  RELEASE_VERSION_HEADER,
} from "@pip/contracts";
import { type Database, findEntityProject, type ProjectEntityType, withTenant } from "@pip/db";
import type { z } from "zod";
import { releaseVersion } from "./lib/version.js";

/** The organization, user and scopes of a live API token (T-062, OQ-020); null when unknown or revoked. */
export interface TokenGrant {
  tokenId: string;
  organizationId: string;
  userId: string;
  scopes: ApiTokenScope[];
}
export type ResolveToken = (presented: string) => Promise<TokenGrant | null>;

export interface McpServerDeps {
  /** Looks the bearer token up on every request, never cached (NFR-17). */
  resolveToken: ResolveToken;
  /** The database the tools read, as the app role (RLS applies). */
  db: Database;
  log?: (entry: Record<string, unknown>) => void;
}

/** What a tool error says: `{ error, message }` as JSON text, with `isError` set. */
export class ToolError extends Error {
  constructor(
    readonly code: McpToolErrorCode,
    message: string,
  ) {
    super(message);
  }
}

function bearer(req: IncomingMessage): string | null {
  const match = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization ?? "");
  return match?.[1] ?? null;
}

function json(
  res: ServerResponse,
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): void {
  res.writeHead(status, { "content-type": "application/json", ...headers });
  res.end(JSON.stringify(body));
}

/** Maps what the standing checks and the context engine throw to a tool error; anything else is `internal`. */
export function toToolError(err: unknown): ToolError {
  if (err instanceof ToolError) return err;
  if (err instanceof ContextForbiddenError) return new ToolError("forbidden", err.message);
  if (err instanceof ContextNotFoundError) return new ToolError("not_found", err.message);
  if (err instanceof ContextAmbiguousError) return new ToolError("ambiguous", err.message);
  if (err instanceof HttpError) {
    if (err.code === "not_found") return new ToolError("not_found", err.message);
    if (err.code === "forbidden") return new ToolError("forbidden", err.message);
  }
  return new ToolError("internal", "Internal error");
}

type Args<T extends McpReadTool> = z.output<(typeof MCP_READ_TOOLS)[T]["input"]>;
const list = <T>(value: T | T[] | undefined): T[] | undefined =>
  value === undefined ? undefined : Array.isArray(value) ? value : [value];

/** The tools of one request, bound to its caller. */
function tools(deps: McpServerDeps, grant: TokenGrant) {
  const caller: Caller = {
    userId: grant.userId,
    token: { id: grant.tokenId, organizationId: grant.organizationId, scopes: grant.scopes },
  };

  /** Runs `fn` in the project's tenant scope with the caller's grants; a project they cannot read is not found. */
  async function inProject<T>(
    projectId: string,
    fn: (tx: Parameters<Parameters<typeof withTenant>[2]>[0], scope: ContextScope) => Promise<T>,
  ) {
    const standing = await requireProject(deps.db, caller, projectId);
    return withTenant(deps.db, { orgId: standing.orgId, userId: grant.userId }, (tx) =>
      fn(tx, { project: standing.project, actor: standing.actor, resource: standing.resource }),
    );
  }

  /** The project of an entity named by id alone, in the token's organization only (OQ-137). */
  async function projectOf(type: ProjectEntityType, id: string): Promise<string> {
    const projectId = await withTenant(deps.db, { orgId: grant.organizationId, userId: grant.userId }, (tx) =>
      findEntityProject(tx, type, id),
    );
    if (!projectId) throw new ContextNotFoundError(type);
    return projectId;
  }

  /** As `inProject`, for an entity: the project's "not found" becomes the entity's, so nothing leaks. */
  async function inProjectOf<T>(
    type: ProjectEntityType,
    id: string,
    fn: Parameters<typeof inProject<T>>[1],
  ): Promise<T> {
    const projectId = await projectOf(type, id);
    try {
      return await inProject(projectId, fn);
    } catch (err) {
      if (err instanceof HttpError && err.code === "not_found") throw new ContextNotFoundError(type);
      throw err;
    }
  }

  const handlers: { [T in McpReadTool]: (args: Args<T>) => Promise<unknown> } = {
    get_project_overview: (a) => inProject(a.project_id, (tx, s) => projectOverview(tx, s)),
    get_repository_context: (a) =>
      inProjectOf("repository", a.repository_id, (tx, s) =>
        repositoryContext(tx, s, a.repository_id, { includeContent: a.include_content }),
      ),
    get_project_tasks: (a) =>
      inProject(a.project_id, (tx, s) =>
        projectTasks(tx, s, {
          statuses: list(a.status),
          assigneeId: a.assignee,
          repositoryId: a.repository_id,
          q: a.query,
          limit: a.limit,
        }),
      ),
    get_recent_activity: (a) =>
      inProject(a.project_id, (tx, s) =>
        recentActivity(tx, s, {
          limit: a.limit,
          since: a.since ? new Date(a.since) : undefined,
          repositoryId: a.repository_id,
        }),
      ),
    get_project_requirements: (a) =>
      inProject(a.project_id, (tx, s) =>
        projectRequirements(tx, s, { statuses: list(a.status), taskId: a.task_id, limit: a.limit }),
      ),
    get_technical_decisions: (a) =>
      inProject(a.project_id, (tx, s) =>
        technicalDecisions(tx, s, {
          query: a.query,
          repositoryId: a.repository_id,
          includeSuperseded: a.include_superseded,
          limit: a.limit,
        }),
      ),
    get_document: (a) =>
      a.document_id
        ? inProjectOf("document", a.document_id, (tx, s) => documentById(tx, s, a.document_id as string))
        : inProject(a.project_id as string, (tx, s) =>
            documentByPath(tx, s, a.path as string, a.repository_id),
          ),
    get_related_entities: (a) =>
      inProjectOf(a.entity_type, a.entity_id, (tx, s) => relatedEntities(tx, s, a.entity_type, a.entity_id)),
  };
  return handlers;
}

/** One MCP server per request, with the read tools of the contract bound to the request's caller. */
function mcpServerFor(deps: McpServerDeps, grant: TokenGrant, version: string): McpServer {
  const server = new McpServer(
    { name: "project-intelligence-platform", version },
    {
      instructions:
        "Read-only project context: tasks, requirements, documents, decisions and git activity of the projects " +
        `your API token's user can read (MCP tools contract ${MCP_TOOLS_CONTRACT_VERSION}). Start with ` +
        "get_project_overview. Every item carries its provenance.",
    },
  );
  const handlers = tools(deps, grant);
  for (const name of Object.keys(MCP_READ_TOOLS) as McpReadTool[]) {
    const tool = MCP_READ_TOOLS[name];
    server.registerTool(
      name,
      {
        title: tool.title,
        description: tool.description,
        inputSchema: tool.input,
        annotations: { readOnlyHint: true, openWorldHint: false },
      },
      async (args: unknown) => {
        try {
          const result = (await (handlers[name] as (a: unknown) => Promise<unknown>)(args)) as Record<
            string,
            unknown
          >;
          return {
            content: [{ type: "text" as const, text: JSON.stringify(result) }],
            structuredContent: result,
          };
        } catch (err) {
          const error = toToolError(err);
          if (error.code === "internal") deps.log?.({ msg: "mcp tool failed", tool: name, err: String(err) });
          return {
            isError: true,
            content: [
              { type: "text" as const, text: JSON.stringify({ error: error.code, message: error.message }) },
            ],
          };
        }
      },
    );
  }
  return server;
}

export function buildMcpServer(deps: McpServerDeps): Server {
  const version = releaseVersion();
  const unauthorized = { error: "unauthorized", message: "Invalid or revoked API token" };
  return createServer((req, res) => {
    const path = req.url?.split("?")[0];
    if (path === "/health") {
      const body: HealthResponse = { status: "ok", service: "mcp", version, dependencies: {} };
      return json(res, 200, body, { [RELEASE_VERSION_HEADER]: version });
    }
    if (path !== "/mcp") {
      res.writeHead(404).end();
      return;
    }
    const presented = bearer(req);
    // RFC 6750: a client without a token learns how to authenticate.
    const challenge = { "www-authenticate": 'Bearer realm="mcp"' };
    if (!presented) return json(res, 401, unauthorized, challenge);
    deps
      .resolveToken(presented)
      .then(async (grant) => {
        if (!grant) return json(res, 401, unauthorized, challenge);
        // Stateless (OQ-143): nothing outlives the request, so a revoked token stops at the next call.
        const server = mcpServerFor(deps, grant, version);
        const transport = new StreamableHTTPServerTransport({
          sessionIdGenerator: undefined,
          enableJsonResponse: true,
        });
        res.on("close", () => {
          void transport.close();
          void server.close();
        });
        await server.connect(transport);
        await transport.handleRequest(req, res);
      })
      .catch((err) => {
        deps.log?.({ msg: "mcp request failed", err: String(err) });
        if (!res.headersSent) json(res, 500, { error: "internal", message: "Internal server error" });
      });
  });
}
