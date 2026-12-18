import { API_ERROR_STATUS, type ApiError, type ApiErrorCode, type ApiIssue } from "@pip/contracts";
import type { FastifyError, FastifyInstance } from "fastify";

/** Throw from a route handler to answer with the `ApiError` envelope. */
export class HttpError extends Error {
  readonly status: number;
  constructor(
    readonly code: ApiErrorCode,
    message: string,
    readonly extra: { issues?: ApiIssue[]; current?: unknown } = {},
  ) {
    super(message);
    this.name = "HttpError";
    this.status = API_ERROR_STATUS[code];
  }
}

const CODE_BY_STATUS: Partial<Record<number, ApiErrorCode>> = {
  401: "unauthorized",
  403: "forbidden",
  404: "not_found",
  409: "version_conflict",
  429: "rate_limited",
};

/** Maps any thrown error to `{ status, body }`; unknown and 5xx errors never leak their message. */
export function toApiError(err: unknown): { status: number; body: ApiError } {
  if (err instanceof HttpError) {
    return { status: err.status, body: { error: err.code, message: err.message, ...err.extra } };
  }
  const status = (err as FastifyError).statusCode;
  if (status !== undefined && status >= 400 && status < 500) {
    const code = CODE_BY_STATUS[status] ?? "bad_request";
    return { status, body: { error: code, message: (err as Error).message } };
  }
  return { status: 500, body: { error: "internal", message: "Internal server error" } };
}

/** Installs the error and not-found handlers: every error response is an `ApiError`. */
export function installErrorHandlers(app: FastifyInstance): void {
  app.setErrorHandler((err, req, reply) => {
    const { status, body } = toApiError(err);
    if (status >= 500) req.log.error({ err }, "request failed");
    return reply.code(status).send(body);
  });
  app.setNotFoundHandler((req, reply) => {
    const body: ApiError = { error: "not_found", message: `Route ${req.method} ${req.url} not found` };
    return reply.code(404).send(body);
  });
}
