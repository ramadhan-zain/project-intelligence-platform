import { HealthResponse } from "../health.js";
import { ACTIVITY_ROUTES } from "./activity.js";
import { AUDIT_ROUTES } from "./audit.js";
import { AUTH_ROUTES } from "./auth.js";
import { CHANGE_REQUEST_ROUTES } from "./change-requests.js";
import { CONFLICT_ROUTES } from "./conflicts.js";
import { CONTEXT_ROUTES } from "./context.js";
import { DESIGN_REFERENCE_ROUTES } from "./design-references.js";
import { DOCUMENTATION_SOURCE_ROUTES } from "./documentation-sources.js";
import { DOCUMENT_ROUTES } from "./documents.js";
import { EVENT_ROUTES } from "./events.js";
import { IMPLEMENTATION_SUMMARY_ROUTES } from "./implementation-summaries.js";
import { INTEGRATION_ROUTES } from "./integrations.js";
import { INVITATION_ROUTES } from "./invitations.js";
import { MANAGEMENT_ROUTES } from "./management.js";
import { NOTIFICATION_ROUTES } from "./notifications.js";
import { ORGANIZATION_ROUTES } from "./organizations.js";
import { PLANNING_ROUTES } from "./planning.js";
import { PROJECT_ROUTES } from "./projects.js";
import { QA_ROUTES } from "./qa-results.js";
import { REPORT_ROUTES } from "./reports.js";
import { REPOSITORY_ROUTES } from "./repositories.js";
import { REQUIREMENT_ROUTES } from "./requirements.js";
import { defineRoute } from "./route.js";
import { SHARE_ROUTES } from "./shares.js";
import { TASK_GIT_ROUTES } from "./task-links.js";
import { TASK_TRACKER_ROUTES } from "./task-trackers.js";
import { TASK_ROUTES } from "./tasks.js";
import { TOKEN_ROUTES } from "./tokens.js";
import { TRACEABILITY_ROUTES } from "./traceability.js";

/** REST contract version (docs/fsd/rest-api-contract.md); grows by minor versions as tasks add routes. */
export const REST_API_CONTRACT_VERSION = "1.31.0";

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
  ...TASK_GIT_ROUTES,
  ...IMPLEMENTATION_SUMMARY_ROUTES,
  ...DOCUMENT_ROUTES,
  ...REQUIREMENT_ROUTES,
  ...TRACEABILITY_ROUTES,
  ...CHANGE_REQUEST_ROUTES,
  ...DESIGN_REFERENCE_ROUTES,
  ...QA_ROUTES,
  ...PLANNING_ROUTES,
  ...MANAGEMENT_ROUTES,
  ...REPORT_ROUTES,
  ...SHARE_ROUTES,
  ...NOTIFICATION_ROUTES,
  ...DOCUMENTATION_SOURCE_ROUTES,
  ...TASK_TRACKER_ROUTES,
  ...ACTIVITY_ROUTES,
  ...CONFLICT_ROUTES,
  ...AUDIT_ROUTES,
  ...EVENT_ROUTES,
  ...CONTEXT_ROUTES,
  ...TOKEN_ROUTES,
] as const;
