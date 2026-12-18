import { ApiError } from "./api/errors.js";
import { buildPath, type RouteDef, type RouteInput, type RouteOutput } from "./api/route.js";

export interface ClientOptions {
  /** Origin of the API, e.g. `https://pip.example.com`; route paths are appended to it. */
  baseUrl: string;
  /** API token for agents (`Authorization: Bearer`). Omit in the browser: the session cookie is sent. */
  token?: string;
  fetch?: typeof fetch;
}

export interface CallOptions {
  /** Sent as `If-Match` on writes to a versioned resource; a stale value answers `409 version_conflict`. */
  ifMatch?: string | number;
  signal?: AbortSignal;
}

/** A non-expected response, carrying the parsed `ApiError` body. */
export class ApiClientError extends Error {
  constructor(
    readonly status: number,
    readonly body: ApiError,
  ) {
    super(`${status} ${body.error}: ${body.message}`);
    this.name = "ApiClientError";
  }
}

type QueryValue = string | number | boolean | null | undefined | readonly (string | number | boolean)[];

/** Encodes a query object; arrays become repeated parameters, undefined and null are left out. */
export function encodeQuery(query: Record<string, QueryValue> = {}): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null) continue;
    for (const v of Array.isArray(value) ? value : [value]) search.append(key, String(v));
  }
  const s = search.toString();
  return s ? `?${s}` : "";
}

function parseJson(text: string): { ok: true; value: unknown } | { ok: false } {
  if (!text) return { ok: true, value: undefined };
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false };
  }
}

/** Typed REST client: argument and result types come from the route definition (packages/contracts/src/api). */
export function createClient(options: ClientOptions) {
  const doFetch = options.fetch ?? globalThis.fetch;
  const base = options.baseUrl.replace(/\/+$/, "");

  async function call<D extends RouteDef>(
    route: D,
    ...[input, callOptions]: Partial<RouteInput<D>> extends RouteInput<D>
      ? [input?: RouteInput<D>, options?: CallOptions]
      : [input: RouteInput<D>, options?: CallOptions]
  ): Promise<RouteOutput<D>> {
    if (route.stream) throw new Error(`${route.operationId} is an event stream: open it with EventSource`);
    const { params, query, body } = (input ?? {}) as {
      params?: Record<string, string | number>;
      query?: Record<string, QueryValue>;
      body?: unknown;
    };
    const headers: Record<string, string> = { accept: "application/json" };
    if (options.token) headers.authorization = `Bearer ${options.token}`;
    if (callOptions?.ifMatch !== undefined) headers["if-match"] = String(callOptions.ifMatch);
    if (body !== undefined) headers["content-type"] = "application/json";

    const res = await doFetch(`${base}${buildPath(route.path, params)}${encodeQuery(query)}`, {
      method: route.method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      credentials: "include",
      signal: callOptions?.signal,
    });
    const json = parseJson(await res.text());
    if (res.status in route.responses && json.ok) return json.value as RouteOutput<D>;

    const parsed = ApiError.safeParse(json.ok ? json.value : undefined);
    throw new ApiClientError(
      res.status,
      parsed.success ? parsed.data : { error: "internal", message: `unexpected HTTP ${res.status}` },
    );
  }

  return { call };
}
export type ApiClient = ReturnType<typeof createClient>;
