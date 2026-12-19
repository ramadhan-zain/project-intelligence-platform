// The typed REST client (T-012) for the browser: same-origin `/api/*`, session cookie sent with every call.
// The web app never talks to the database (dependency rule `web-no-db`) and holds no server secret.
import { ApiClientError, createClient } from "@pip/contracts";

// `fetch` is looked up per call, so a test (or a polyfill) that replaces it later is used.
export const api = createClient({ baseUrl: "", fetch: (input, init) => globalThis.fetch(input, init) });

/** The API error code of a failed call (`invalid_credentials`, `not_found`, …), else null. */
export function errorCode(err: unknown): string | null {
  return err instanceof ApiClientError ? err.body.error : null;
}

/** A message for the user: the API's own message, or a generic one for network failures. */
export function errorMessage(err: unknown): string {
  if (err instanceof ApiClientError) return err.body.message;
  return "Something went wrong. Check your connection and try again.";
}

export { ApiClientError };
