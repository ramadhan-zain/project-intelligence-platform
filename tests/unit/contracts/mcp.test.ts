// MCP tools contract 1.1 (T-063, T-064): the eight read tools in contract order, strict inputs, `get_document`'s
// either-or input, and the five write tools.
import {
  GetDocumentInput,
  GetProjectTasksInput,
  MCP_READ_TOOL_NAMES,
  MCP_READ_TOOLS,
  MCP_TOOLS_CONTRACT_VERSION,
  MCP_WRITE_TOOL_NAMES,
  McpReadToolInputs,
  McpWriteToolInputs,
  UpdateTaskStatusInput,
} from "@pip/contracts";
import { describe, expect, it } from "vitest";

const ID = "7f1c3a52-9f0e-4c1b-8d2a-3b4c5d6e7f80";

describe("MCP read tools", () => {
  it("lists the eight read tools of the contract at 1.1", () => {
    expect(MCP_TOOLS_CONTRACT_VERSION).toBe("1.1");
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

describe("MCP write tools (T-064)", () => {
  it("lists the five write tools of FR-8.2, in contract order", () => {
    expect(MCP_WRITE_TOOL_NAMES).toEqual([
      "update_task_status",
      "add_project_note",
      "publish_progress",
      "create_change_request",
      "submit_implementation_summary",
    ]);
    expect(Object.keys(McpWriteToolInputs.shape)).toEqual(MCP_WRITE_TOOL_NAMES);
  });

  it("refuses an unknown status, an unknown argument and an empty note", () => {
    expect(UpdateTaskStatusInput.safeParse({ task_id: ID, status: "done", note: "Shipped" }).success).toBe(
      true,
    );
    expect(UpdateTaskStatusInput.safeParse({ task_id: ID, status: "finished" }).success).toBe(false);
    expect(UpdateTaskStatusInput.safeParse({ task_id: ID, status: "done", force: true }).success).toBe(false);
    expect(UpdateTaskStatusInput.safeParse({ task_id: ID, status: "done", note: "  " }).success).toBe(false);
  });
});
