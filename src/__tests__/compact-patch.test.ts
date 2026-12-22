/**
 * compactPatchResult (src/tools/compact-patch.ts) and its use on cw_update_ticket
 * and cw_update_project_ticket. ConnectWise is stubbed at global fetch.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createMcpServer } from "../mcp-server.js";
import { resetSharedStore } from "../pii/index.js";
import { compactPatchResult, stripInfo, topLevelField } from "../tools/compact-patch.js";

const CONFIG = {
  baseUrl: "https://cw.example.com",
  companyId: "acme",
  publicKey: "pub",
  privateKey: "priv",
  clientId: "cid",
};

const FULL_TICKET = {
  id: 42,
  summary: "Printer offline",
  board: { id: 1, name: "Help Desk", _info: { board_href: "x" } },
  status: { id: 5, name: "In Progress", _info: { status_href: "x" } },
  priority: { id: 3, name: "Medium", _info: { priority_href: "x" } },
  type: { id: 7, name: "Hardware", _info: { type_href: "x" } },
  company: { id: 9, identifier: "Contoso", name: "Contoso" },
  initialDescription: "x".repeat(2000),
  _info: { lastUpdated: "2026-12-22T00:00:00Z" },
};

describe("compactPatchResult", () => {
  it("topLevelField takes the first path segment", () => {
    expect(topLevelField("status/id")).toBe("status");
    expect(topLevelField("/summary")).toBe("summary");
    expect(topLevelField("")).toBe("");
  });

  it("stripInfo removes _info at every depth", () => {
    expect(stripInfo({ a: { _info: 1, b: [{ _info: 2, c: 3 }] }, _info: 4 })).toEqual({ a: { b: [{ c: 3 }] } });
  });

  it("returns only the patched fields, without _info", () => {
    const out = compactPatchResult(42, FULL_TICKET, [
      { path: "status/id" },
      { path: "priority/id" },
    ]);
    expect(out).toEqual({
      id: 42,
      updated: { status: { id: 5, name: "In Progress" }, priority: { id: 3, name: "Medium" } },
    });
    expect(JSON.stringify(out)).not.toContain("initialDescription");
  });

  it("lists a field once when two operations touch it", () => {
    const out = compactPatchResult(42, FULL_TICKET, [{ path: "type/id" }, { path: "type/name" }]);
    expect(Object.keys(out.updated as object)).toEqual(["type"]);
  });

  it("shows null for a field that is absent from the response", () => {
    const out = compactPatchResult(42, { id: 42 }, [{ path: "item/id" }]);
    expect(out).toEqual({ id: 42, updated: { item: null } });
  });

  it("returns a note when ConnectWise sent no body", () => {
    const out = compactPatchResult(42, undefined, [{ path: "summary" }]);
    expect(out.id).toBe(42);
    expect(out.updated).toBeNull();
    expect(String(out.note)).toContain("no record body");
  });
});

describe("update tools return the compact result", () => {
  let calls: { url: string; method: string; body?: string }[];

  beforeEach(() => {
    resetSharedStore();
    calls = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string, init?: { method?: string; body?: string }) => {
        calls.push({ url: input, method: init?.method ?? "GET", body: init?.body });
        return new Response(JSON.stringify(FULL_TICKET), { status: 200, headers: { "Content-Type": "application/json" } });
      }),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  async function connect(): Promise<Client> {
    const server = createMcpServer(CONFIG);
    const [a, b] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "test", version: "0" });
    await Promise.all([server.connect(a), client.connect(b)]);
    return client;
  }

  it("cw_update_ticket sends the patch unchanged and returns only { id, updated }", async () => {
    const client = await connect();
    const operations = [{ op: "replace", path: "status/id", value: 5 }];
    const result = (await client.callTool({ name: "cw_update_ticket", arguments: { id: 42, operations } })) as {
      content: { text: string }[];
    };
    const patch = calls.find((c) => c.method === "PATCH")!;
    expect(patch.url).toContain("/service/tickets/42");
    expect(JSON.parse(patch.body!)).toEqual(operations);
    const parsed = JSON.parse(result.content[0].text);
    expect(parsed).toEqual({ id: 42, updated: { status: { id: 5, name: "In Progress" } } });
    expect(result.content[0].text.length).toBeLessThan(200);
  });

  it("cw_update_project_ticket returns only { id, updated }", async () => {
    const client = await connect();
    const result = (await client.callTool({
      name: "cw_update_project_ticket",
      arguments: { id: 8, operations: [{ op: "replace", path: "summary", value: "Printer offline" }] },
    })) as { content: { text: string }[] };
    expect(JSON.parse(result.content[0].text)).toEqual({ id: 42, updated: { summary: "Printer offline" } });
  });
});
