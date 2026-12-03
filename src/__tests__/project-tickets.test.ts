/**
 * Project ticket and project update tools (added 2026-12-02).
 * UNVERIFIED against a live ConnectWise instance: these tests only prove the
 * request each tool builds, with ConnectWise stubbed at global fetch. They do
 * not prove Manage accepts the endpoints. No live calls.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createMcpServer } from "../mcp-server.js";
import { resetSharedStore } from "../pii/index.js";
import { classifyTool, isAllowed } from "../guard/policy.js";

const CONFIG = {
  baseUrl: "https://cw.example.com",
  companyId: "acme",
  publicKey: "pub",
  privateKey: "priv",
  clientId: "cid",
};

interface Call {
  url: string;
  method: string;
  body?: string;
}

let calls: Call[];
let responseBody: unknown;
let failStatus: Record<string, number>;

async function connect(): Promise<Client> {
  const server = createMcpServer(CONFIG);
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "0" });
  await Promise.all([server.connect(a), client.connect(b)]);
  return client;
}

function textOf(result: unknown): string {
  const r = result as { content?: { type: string; text?: string }[] };
  return (r.content ?? []).map((c) => c.text ?? "").join("\n");
}

beforeEach(() => {
  resetSharedStore();
  calls = [];
  responseBody = {};
  failStatus = {};
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: { method?: string; body?: unknown }) => {
      const method = init?.method ?? "GET";
      calls.push({ url: input, method, body: typeof init?.body === "string" ? init.body : undefined });
      const path = new URL(input).pathname;
      const status = failStatus[path];
      if (status) return new Response("{}", { status });
      return new Response(JSON.stringify(responseBody), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }),
  );
  vi.stubEnv("PII_MODE", "on");
  vi.stubEnv("PII_KEY", "e2e-test-key-not-a-secret");
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const find = (frag: string): Call => calls.find((c) => c.url.includes(frag))!;

describe("project ticket tool classification", () => {
  it("classifies reads as read and mutations as write", () => {
    for (const name of [
      "cw_get_project_ticket_count",
      "cw_get_project_ticket_notes_count",
      "cw_get_project_ticket_documents",
      "cw_get_project_ticket_documents_count",
      "cw_get_project_ticket_configurations",
      "cw_get_project_ticket_configurations_count",
    ]) {
      expect(classifyTool(name)).toBe("read");
      expect(isAllowed("read", name)).toBe(true);
    }
    for (const name of [
      "cw_create_project_ticket",
      "cw_update_project_ticket",
      "cw_update_project_ticket_configurations",
      "cw_update_project",
    ]) {
      expect(classifyTool(name)).toBe("write");
      expect(isAllowed("read", name)).toBe(false);
      expect(isAllowed("write", name)).toBe(true);
    }
  });
});

describe("project ticket reads", () => {
  it("cw_get_project_ticket_count combines projectId and conditions", async () => {
    responseBody = { count: 4 };
    const client = await connect();
    const result = await client.callTool({
      name: "cw_get_project_ticket_count",
      arguments: { projectId: 77, conditions: "closedFlag=false" },
    });
    const url = new URL(find("/project/tickets/count").url);
    expect(url.searchParams.get("conditions")).toBe("project/id=77 and closedFlag=false");
    expect(JSON.parse(textOf(result))).toEqual({ count: 4 });
  });

  it("cw_get_project_ticket_count sends no conditions when none given", async () => {
    const client = await connect();
    await client.callTool({ name: "cw_get_project_ticket_count", arguments: {} });
    expect(new URL(find("/project/tickets/count").url).searchParams.has("conditions")).toBe(false);
  });

  it("cw_get_project_ticket_notes_count calls allNotes/count only, with no fallback", async () => {
    responseBody = { count: 6 };
    const client = await connect();
    const result = await client.callTool({ name: "cw_get_project_ticket_notes_count", arguments: { id: 9 } });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toContain("/project/tickets/9/allNotes/count");
    expect(JSON.parse(textOf(result))).toEqual({ count: 6 });
  });

  it("cw_get_project_ticket_documents filters /system/documents by ProjectTicket and never downloads", async () => {
    responseBody = [];
    const client = await connect();
    await client.callTool({
      name: "cw_get_project_ticket_documents",
      arguments: { id: 12, conditions: "id>0" },
    });
    const call = find("/system/documents");
    const url = new URL(call.url);
    expect(url.searchParams.get("conditions")).toBe("recordType='ProjectTicket' and recordId=12 and id>0");
    expect(url.searchParams.get("page")).toBe("1");
    expect(url.searchParams.get("pageSize")).toBe("25");
    expect(calls.every((c) => !c.url.includes("/download"))).toBe(true);
  });

  it("cw_get_project_ticket_documents_count uses /system/documents/count", async () => {
    responseBody = { count: 2 };
    const client = await connect();
    const result = await client.callTool({ name: "cw_get_project_ticket_documents_count", arguments: { id: 12 } });
    const url = new URL(find("/system/documents/count").url);
    expect(url.searchParams.get("conditions")).toBe("recordType='ProjectTicket' and recordId=12");
    expect(JSON.parse(textOf(result))).toEqual({ count: 2 });
  });

  it("configuration reads use /project/tickets/{id}/configurations", async () => {
    const client = await connect();
    await client.callTool({ name: "cw_get_project_ticket_configurations", arguments: { id: 5 } });
    await client.callTool({ name: "cw_get_project_ticket_configurations_count", arguments: { id: 5 } });
    expect(calls.some((c) => /\/project\/tickets\/5\/configurations(\?|$)/.test(c.url))).toBe(true);
    expect(calls.some((c) => c.url.includes("/project/tickets/5/configurations/count"))).toBe(true);
  });
});

describe("project ticket writes (request shape only)", () => {
  it("cw_create_project_ticket posts project/phase/board objects", async () => {
    const client = await connect();
    await client.callTool({
      name: "cw_create_project_ticket",
      arguments: { summary: "Test task", projectId: 77, phaseId: 3, boardId: 40, statusId: 1 },
    });
    const call = find("/project/tickets");
    expect(call.method).toBe("POST");
    expect(JSON.parse(call.body!)).toEqual({
      summary: "Test task",
      project: { id: 77 },
      phase: { id: 3 },
      board: { id: 40 },
      status: { id: 1 },
    });
  });

  it("cw_create_project_ticket requires projectId", async () => {
    const client = await connect();
    const result = await client.callTool({ name: "cw_create_project_ticket", arguments: { summary: "x" } });
    expect((result as { isError?: boolean }).isError).toBe(true);
    expect(calls).toHaveLength(0);
  });

  it("cw_update_project_ticket sends JSON Patch to PATCH /project/tickets/{id}", async () => {
    const client = await connect();
    const operations = [{ op: "replace", path: "summary", value: "New" }];
    await client.callTool({ name: "cw_update_project_ticket", arguments: { id: 8, operations } });
    const call = find("/project/tickets/8");
    expect(call.method).toBe("PATCH");
    expect(JSON.parse(call.body!)).toEqual(operations);
  });

  it("cw_update_project sends JSON Patch to PATCH /project/projects/{id}", async () => {
    const client = await connect();
    const operations = [{ op: "replace", path: "name", value: "Renamed" }];
    await client.callTool({ name: "cw_update_project", arguments: { id: 77, operations } });
    const call = find("/project/projects/77");
    expect(call.method).toBe("PATCH");
    expect(JSON.parse(call.body!)).toEqual(operations);
  });

  it("cw_update_project rejects an empty operations list without calling ConnectWise", async () => {
    const client = await connect();
    const result = await client.callTool({ name: "cw_update_project", arguments: { id: 77, operations: [] } });
    expect((result as { isError?: boolean }).isError).toBe(true);
    expect(calls).toHaveLength(0);
  });

  it("cw_update_project_ticket_configurations adds then removes and reports each outcome", async () => {
    const client = await connect();
    const result = await client.callTool({
      name: "cw_update_project_ticket_configurations",
      arguments: {
        id: 5,
        operations: [
          { action: "add", configurationId: 100 },
          { action: "remove", configurationId: 101 },
        ],
      },
    });
    const post = calls.find((c) => c.method === "POST" && c.url.includes("/project/tickets/5/configurations"))!;
    expect(JSON.parse(post.body!)).toEqual({ id: 100 });
    expect(calls.some((c) => c.method === "DELETE" && c.url.includes("/project/tickets/5/configurations/101"))).toBe(true);
    const parsed = JSON.parse(textOf(result));
    expect(parsed.success).toBe(true);
    expect(parsed.results).toHaveLength(2);
  });
});
