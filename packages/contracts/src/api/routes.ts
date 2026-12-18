import { HealthResponse } from "../health.js";
import { AUDIT_ROUTES } from "./audit.js";
import { AUTH_ROUTES } from "./auth.js";
import { EVENT_ROUTES } from "./events.js";
import { INVITATION_ROUTES } from "./invitations.js";
import { ORGANIZATION_ROUTES } from "./organizations.js";
import { PROJECT_ROUTES } from "./projects.js";
import { REPOSITORY_ROUTES } from "./repositories.js";
import { defineRoute } from "./route.js";

/** REST contract version (docs/fsd/rest-api-contract.md); grows by minor versions as tasks add routes. */
export const REST_API_CONTRACT_VERSION = "1.8.0";

export const healthRoute = defineRoute({
  method: "GET",
  path: "/health",
  operationId: "getHealth",
  summary: "Dependency status; the release version is in the X-Release-Version header",
  tag: "health",
  auth: "none",
  responses: { 200: HealthResponse, 503: HealthResponse },
  errors: [],
});

/** Every route the API serves. Adding one changes `apps/api/openapi.json` (`make schemas`). */
export const ROUTES = [
  healthRoute,
  ...AUTH_ROUTES,
  ...INVITATION_ROUTES,
  ...ORGANIZATION_ROUTES,
  ...PROJECT_ROUTES,
  ...REPOSITORY_ROUTES,
  ...AUDIT_ROUTES,
  ...EVENT_ROUTES,
] as const;
