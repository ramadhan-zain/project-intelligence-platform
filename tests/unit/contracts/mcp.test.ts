// MCP tools contract 1.0 (T-063): the eight read tools in contract order, strict inputs, and `get_document`'s
// either-or input.
import {
  GetDocumentInput,
  GetProjectTasksInput,
  MCP_READ_TOOL_NAMES,
  MCP_READ_TOOLS,
  MCP_TOOLS_CONTRACT_VERSION,
  McpReadToolInputs,
} from "@pip/contracts";
import { describe, expect, it } from "vitest";

const ID = "7f1c3a52-9f0e-4c1b-8d2a-3b4c5d6e7f80";

describe("MCP read tools", () => {
  it("lists the eight read tools of the contract at 1.0", () => {
    expect(MCP_TOOLS_CONTRACT_VERSION).toBe("1.0");
    expect(MCP_READ_TOOL_NAMES).toEqual([
      "get_project_overview",
      "get_repository_context",
      "get_project_tasks",
      "get_recent_activity",
      "get_project_requirements",
      "get_technical_decisions",
      "get_document",
      "get_related_entities",
    ]);
    for (const name of MCP_READ_TOOL_NAMES)
      expect(MCP_READ_TOOLS[name].description.length).toBeGreaterThan(20);
    expect(Object.keys(McpReadToolInputs.shape)).toEqual(MCP_READ_TOOL_NAMES);
  });

  it("refuses unknown arguments and out-of-range limits", () => {
    expect(
      GetProjectTasksInput.safeParse({ project_id: ID, status: ["todo", "done"], limit: 100 }).success,
    ).toBe(true);
    expect(GetProjectTasksInput.safeParse({ project_id: ID, projectId: ID }).success).toBe(false);
    expect(GetProjectTasksInput.safeParse({ project_id: ID, limit: 101 }).success).toBe(false);
    expect(GetProjectTasksInput.safeParse({ project_id: ID, status: "finished" }).success).toBe(false);
  });

  it("get_document takes a document id, or a project and a path, never both", () => {
    expect(GetDocumentInput.safeParse({ document_id: ID }).success).toBe(true);
    expect(GetDocumentInput.safeParse({ project_id: ID, path: "CLAUDE.md", repository_id: ID }).success).toBe(
      true,
    );
    expect(GetDocumentInput.safeParse({ project_id: ID }).success).toBe(false);
    expect(GetDocumentInput.safeParse({}).success).toBe(false);
    expect(GetDocumentInput.safeParse({ document_id: ID, project_id: ID, path: "CLAUDE.md" }).success).toBe(
      false,
    );
  });
});
