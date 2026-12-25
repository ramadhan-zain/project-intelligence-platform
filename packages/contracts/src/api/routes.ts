import { HealthResponse } from "../health.js";
import { ACTIVITY_ROUTES } from "./activity.js";
import { AUDIT_ROUTES } from "./audit.js";
import { AUTH_ROUTES } from "./auth.js";
import { CONFLICT_ROUTES } from "./conflicts.js";
import { DOCUMENT_ROUTES } from "./documents.js";
import { EVENT_ROUTES } from "./events.js";
import { INTEGRATION_ROUTES } from "./integrations.js";
import { INVITATION_ROUTES } from "./invitations.js";
import { ORGANIZATION_ROUTES } from "./organizations.js";
import { PLANNING_ROUTES } from "./planning.js";
import { PROJECT_ROUTES } from "./projects.js";
import { REPOSITORY_ROUTES } from "./repositories.js";
import { defineRoute } from "./route.js";
import { TASK_ROUTES } from "./tasks.js";
import { TOKEN_ROUTES } from "./tokens.js";

/** REST contract version (docs/fsd/rest-api-contract.md); grows by minor versions as tasks add routes. */
export const REST_API_CONTRACT_VERSION = "1.17.0";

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
  ...INTEGRATION_ROUTES,
  ...TASK_ROUTES,
  ...DOCUMENT_ROUTES,
  ...PLANNING_ROUTES,
  ...ACTIVITY_ROUTES,
  ...CONFLICT_ROUTES,
  ...AUDIT_ROUTES,
  ...EVENT_ROUTES,
  ...TOKEN_ROUTES,
] as const;
