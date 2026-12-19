// Permission checks in jobs (NFR-10): the same evaluator the API uses, `can` from @pip/domain, never a copy.
import { type Action, type Actor, can, type Resource } from "@pip/domain";
import { UnrecoverableError } from "bullmq";

/** The job's actor may not take the action. Not retried: the same grants give the same answer. */
export class JobForbiddenError extends UnrecoverableError {
  constructor(
    readonly action: Action,
    readonly resource: Resource,
  ) {
    super(`job forbidden: ${action} on ${resource.projectId ?? resource.organizationId}`);
    this.name = "JobForbiddenError";
  }
}

/** Throws `JobForbiddenError` unless `can(actor, action, resource)`. */
export function authorize(actor: Actor, action: Action, resource: Resource): void {
  if (!can(actor, action, resource)) throw new JobForbiddenError(action, resource);
}
