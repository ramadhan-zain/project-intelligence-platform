// Task id extraction and link precedence (T-015, FR-4.6, BR-017, OQ-010, OQ-101).
import {
  activeLinks,
  compilePatterns,
  extractTaskLinks,
  mergeTaskLinks,
  TaskLinkConfigError,
  type TaskLinkRef,
} from "@pip/domain";
import { describe, expect, it } from "vitest";

const API = "11111111-1111-4111-8111-111111111111";
const WEB = "22222222-2222-4222-8222-222222222222";
const patterns = compilePatterns([
  { integrationId: API, pattern: "TASK-\\d+" },
  { integrationId: WEB, pattern: "WEB-\\d+" },
]);

describe("extractTaskLinks (FR-4.6)", () => {
  it("finds the id in a branch name and in a commit message, with the source of each", () => {
    expect(
      extractTaskLinks([{ source: "branch", text: "feature/TASK-102-authentication" }], patterns),
    ).toEqual([{ integrationId: API, taskExternalId: "TASK-102", source: "branch" }]);
    expect(
      extractTaskLinks([{ source: "message", text: "feat(auth): add sign-in [TASK-102]" }], patterns),
    ).toEqual([{ integrationId: API, taskExternalId: "TASK-102", source: "message" }]);
  });

  it("supports one pattern per integration and several ids per text", () => {
    const links = extractTaskLinks(
      [{ source: "description", text: "Closes TASK-7 and WEB-12, see also TASK-8." }],
      patterns,
    );
    expect(links.map((l) => [l.integrationId, l.taskExternalId])).toEqual([
      [API, "TASK-7"],
      [API, "TASK-8"],
      [WEB, "WEB-12"],
    ]);
  });

  it("matches whole tokens only, case-sensitive", () => {
    const texts = [{ source: "message" as const, text: "XTASK-1 TASK-10a task-3 TASK-" }];
    expect(extractTaskLinks(texts, patterns)).toEqual([]);
    expect(extractTaskLinks([{ source: "message", text: "(TASK-10)" }], patterns)[0]?.taskExternalId).toBe(
      "TASK-10",
    );
  });

  it("keeps one link per task, the strongest convention source", () => {
    const links = extractTaskLinks(
      [
        { source: "message", text: "TASK-1" },
        { source: "branch", text: "fix/TASK-1" },
        { source: "description", text: "TASK-1" },
      ],
      patterns,
    );
    expect(links).toEqual([{ integrationId: API, taskExternalId: "TASK-1", source: "branch" }]);
  });

  it("refuses patterns that do not compile or match nothing", () => {
    expect(() => compilePatterns([{ integrationId: API, pattern: "TASK-(" }])).toThrow(TaskLinkConfigError);
    expect(() => compilePatterns([{ integrationId: API, pattern: "\\d*" }])).toThrow(TaskLinkConfigError);
  });
});

describe("mergeTaskLinks (BR-017, OQ-101)", () => {
  const manual: TaskLinkRef = { integrationId: API, taskExternalId: "TASK-5", source: "manual" };
  const adapter: TaskLinkRef = { integrationId: API, taskExternalId: "TASK-6", source: "adapter" };

  it("keeps manual and adapter links through re-extraction and lets them override convention", () => {
    const first = mergeTaskLinks(
      [manual, adapter],
      [
        { integrationId: API, taskExternalId: "TASK-5", source: "branch" },
        { integrationId: API, taskExternalId: "TASK-9", source: "message" },
      ],
    );
    expect(first).toEqual([
      manual,
      adapter,
      { integrationId: API, taskExternalId: "TASK-9", source: "message" },
    ]);
    // The branch was renamed: TASK-9 is gone from the texts, the explicit links stay.
    expect(mergeTaskLinks(first, [])).toEqual([manual, adapter]);
  });

  it("never re-links a task a person unlinked by hand", () => {
    const unlinked: TaskLinkRef = { ...manual, suppressed: true };
    const links = mergeTaskLinks(
      [unlinked],
      [{ integrationId: API, taskExternalId: "TASK-5", source: "branch" }],
    );
    expect(links).toEqual([unlinked]);
    expect(activeLinks(links)).toEqual([]);
    const sameIdOtherIntegration: TaskLinkRef = {
      integrationId: WEB,
      taskExternalId: "TASK-5",
      source: "branch",
    };
    expect(mergeTaskLinks([unlinked], [sameIdOtherIntegration])).toEqual([unlinked, sameIdOtherIntegration]);
  });

  it("ignores explicit sources passed as extraction", () => {
    expect(mergeTaskLinks([], [manual])).toEqual([]);
  });
});
