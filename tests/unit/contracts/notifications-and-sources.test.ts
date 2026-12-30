// Notification and documentation source contract schemas (T-086, T-097; FR-12.1, FR-12.2, FR-11.7; OQ-170 – OQ-172,
// OQ-175).
import {
  CreateDocumentationSourceBody,
  ListNotificationsQuery,
  UpdateNotificationSettingsBody,
} from "@pip/contracts";
import { describe, expect, it } from "vitest";

const ORG = "6f1c2c1e-6a0e-4c1a-9f57-3f0d2a6b9c11";
const PROJECT = "0b7d4e2a-1f3c-4d5e-8a9b-c0d1e2f3a4b5";
const PAGE = "0123456789abcdef0123456789abcdef";

const fields = (r: { success: boolean; error?: { issues: { path: PropertyKey[] }[] } }) =>
  r.success ? [] : (r.error?.issues ?? []).map((i) => i.path.join("."));

describe("ListNotificationsQuery", () => {
  it("reads `unread` as a boolean, false when absent", () => {
    expect(ListNotificationsQuery.parse({ organization_id: ORG, unread: "true" }).unread).toBe(true);
    expect(ListNotificationsQuery.parse({ organization_id: ORG, unread: "false" }).unread).toBe(false);
    expect(ListNotificationsQuery.parse({ organization_id: ORG }).unread).toBe(false);
    expect(ListNotificationsQuery.safeParse({ organization_id: ORG, unread: "yes" }).success).toBe(false);
  });
});

describe("UpdateNotificationSettingsBody", () => {
  it("takes kinds turned off for the organization, or a project muted", () => {
    expect(
      UpdateNotificationSettingsBody.parse({ organization_id: ORG, disabled_kinds: ["task_assigned"] }),
    ).toEqual({ organization_id: ORG, project_id: null, disabled_kinds: ["task_assigned"] });
    expect(
      UpdateNotificationSettingsBody.safeParse({ organization_id: ORG, project_id: PROJECT, muted: true })
        .success,
    ).toBe(true);
  });

  it("refuses a body that changes nothing, and muting the organization", () => {
    expect(UpdateNotificationSettingsBody.safeParse({ organization_id: ORG }).success).toBe(false);
    expect(fields(UpdateNotificationSettingsBody.safeParse({ organization_id: ORG, muted: true }))).toEqual([
      "muted",
    ]);
  });
});

describe("CreateDocumentationSourceBody", () => {
  const base = { provider: "notion", name: "Handbook", token: "t" };

  it("takes pages, databases and categories by Notion id, dashed or not", () => {
    const body = CreateDocumentationSourceBody.parse({
      ...base,
      pages: [PAGE],
      databases: ["01234567-89ab-cdef-0123-456789abcdef"],
      categories: { [PAGE]: "architecture" },
    });
    expect(body).toMatchObject({ pages: [PAGE], categories: { [PAGE]: "architecture" } });
    expect(CreateDocumentationSourceBody.parse({ ...base, databases: [PAGE] }).pages).toEqual([]);
  });

  it("needs a page or a database, and Notion ids", () => {
    expect(fields(CreateDocumentationSourceBody.safeParse(base))).toEqual(["pages"]);
    expect(fields(CreateDocumentationSourceBody.safeParse({ ...base, pages: ["not-an-id"] }))).toEqual([
      "pages.0",
    ]);
    expect(
      CreateDocumentationSourceBody.safeParse({ ...base, provider: "confluence", pages: [PAGE] }).success,
    ).toBe(false);
  });
});
