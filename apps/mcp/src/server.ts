// The MCP server (T-063, FR-8.1, OQ-020, OQ-143): Streamable HTTP at `/mcp`, stateless, each request authenticated
// by its API token (T-062), looked up every time, never cached (NFR-17). The read tools of the MCP tools contract
// call the API's context engine (T-060) in the caller's tenant scope and with their own project grants, through the
// same standing checks as the REST routes, so an agent sees exactly what its user may see. A tool the caller may not
// use answers a tool error (`isError`), never empty data. The write tools (T-064, `tools/write/`) need a `write`
// token, are audited and stay agent-generated until a person accepts them (BR-012).
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { ContextAmbiguousError, ContextForbiddenError, ContextNotFoundError } from "@pip/api/context";
import { contextTools } from "@pip/api/context/tools";
import { HttpError } from "@pip/api/errors";
import {
  type ApiTokenScope,
  type HealthResponse,
  MCP_READ_TOOLS,
  MCP_TOOLS_CONTRACT_VERSION,
  MCP_WRITE_TOOLS,
  type McpReadTool,
  type McpToolErrorCode,
  type McpWriteTool,
  RELEASE_VERSION_HEADER,
} from "@pip/contracts";
import type { Database } from "@pip/db";
import type { z } from "zod";
import { releaseVersion } from "./lib/version.js";
import { writeRefusal, writeTools } from "./tools/write/index.js";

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
  const refusal = writeRefusal(err);
  if (refusal) return new ToolError(refusal.code, refusal.message);
  if (err instanceof ContextForbiddenError) return new ToolError("forbidden", err.message);
  if (err instanceof ContextNotFoundError) return new ToolError("not_found", err.message);
  if (err instanceof ContextAmbiguousError) return new ToolError("ambiguous", err.message);
  if (err instanceof HttpError) {
    if (err.code === "not_found") return new ToolError("not_found", err.message);
    if (err.code === "forbidden") return new ToolError("forbidden", err.message);
  }
  return new ToolError("internal", "Internal error");
}

/** One MCP server per request, with the read tools of the contract bound to the request's caller. */
function mcpServerFor(deps: McpServerDeps, grant: TokenGrant, version: string): McpServer {
  const server = new McpServer(
    { name: "project-intelligence-platform", version },
    {
      instructions:
        "Project context: tasks, requirements, documents, decisions and git activity of the projects your API " +
        `token's user can read (MCP tools contract ${MCP_TOOLS_CONTRACT_VERSION}). Start with ` +
        "get_project_overview. Every item carries its provenance. With a write token: update task status, add " +
        "notes, publish progress and implementation summaries; what you write is marked agent-generated.",
    },
  );
  const handlers = contextTools(deps.db, {
    userId: grant.userId,
    token: { id: grant.tokenId, organizationId: grant.organizationId, scopes: grant.scopes },
  });
  const writes = writeTools(
    deps.db,
    {
      userId: grant.userId,
      token: { id: grant.tokenId, organizationId: grant.organizationId, scopes: grant.scopes },
    },
    grant,
  );
  const register = (
    name: string,
    tool: { title: string; description: string; input: z.ZodObject },
    readOnly: boolean,
    handler: (a: unknown) => Promise<unknown>,
  ) =>
    server.registerTool(
      name,
      {
        title: tool.title,
        description: tool.description,
        inputSchema: tool.input,
        annotations: readOnly
          ? { readOnlyHint: true, openWorldHint: false }
          : { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      },
      async (args: unknown) => {
        try {
          const result = (await handler(args)) as Record<string, unknown>;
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
  for (const name of Object.keys(MCP_READ_TOOLS) as McpReadTool[]) {
    register(name, MCP_READ_TOOLS[name], true, handlers[name] as (a: unknown) => Promise<unknown>);
  }
  for (const name of Object.keys(MCP_WRITE_TOOLS) as McpWriteTool[]) {
    register(name, MCP_WRITE_TOOLS[name], false, writes[name] as (a: unknown) => Promise<unknown>);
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
