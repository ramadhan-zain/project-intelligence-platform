import { createServer, type IncomingMessage, type Server } from "node:http";
import { type HealthResponse, RELEASE_VERSION_HEADER } from "@pip/contracts";
import { releaseVersion } from "./lib/version.js";

/** The organization, user and scopes of a live API token (T-062, OQ-020); null when unknown or revoked. */
export interface TokenGrant {
  tokenId: string;
  organizationId: string;
  userId: string;
  scopes: string[];
}
export type ResolveToken = (presented: string) => Promise<TokenGrant | null>;

export interface McpServerDeps {
  /** Looks the bearer token up on every request, never cached (NFR-17). */
  resolveToken: ResolveToken;
}

function bearer(req: IncomingMessage): string | null {
  const match = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization ?? "");
  return match?.[1] ?? null;
}

function json(res: import("node:http").ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

// MCP tools arrive with T-063 / T-064 (Streamable HTTP at /mcp, OQ-020). Until then /mcp authenticates the API
// token (T-062) and answers 501.
export function buildMcpServer(deps: McpServerDeps): Server {
  const version = releaseVersion();
  return createServer((req, res) => {
    if (req.url === "/health") {
      const body: HealthResponse = { status: "ok", service: "mcp", version, dependencies: {} };
      res.writeHead(200, { "content-type": "application/json", [RELEASE_VERSION_HEADER]: version });
      res.end(JSON.stringify(body));
      return;
    }
    if (req.url?.startsWith("/mcp")) {
      const presented = bearer(req);
      const unauthorized = { error: "unauthorized", message: "Invalid or revoked API token" };
      if (!presented) return json(res, 401, unauthorized);
      deps
        .resolveToken(presented)
        .then((grant) => {
          if (!grant) return json(res, 401, unauthorized);
          json(res, 501, { error: "not_implemented", message: "MCP tools land with T-063" });
        })
        .catch(() => json(res, 500, { error: "internal", message: "Internal server error" }));
      return;
    }
    res.writeHead(404).end();
  });
}
