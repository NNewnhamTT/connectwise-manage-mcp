/**
 * cw_categorize_ticket and the board lookup tools cw_list_board_types,
 * cw_list_board_subtypes and cw_list_board_items (added 2026-12-22).
 * ConnectWise is stubbed at global fetch: these tests prove the requests the tools
 * build and what they return, not what Manage does with them. No live calls.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createMcpServer } from "../mcp-server.js";
import { resetSharedStore } from "../pii/index.js";
import { classifyTool } from "../guard/policy.js";
import { resolveRef } from "../tools/ticket-categorize.js";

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
let ticket: Record<string, unknown>;
let lists: Record<string, unknown>;
let patchResponse: (body: unknown) => unknown;
let patchStatus: number;

const TYPES = [
  { id: 7, name: "Hardware" },
  { id: 8, name: "Software" },
  { id: 9, name: "Retired", inactiveFlag: true },
];
const SUBTYPES = [
  { id: 20, name: "Printer" },
  { id: 21, name: "Laptop" },
];
const ITEMS = [
  { id: 30, name: "Default" },
  { id: 31, name: "Toner" },
  { id: 32, name: "Toner" },
];

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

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

function isError(result: unknown): boolean {
  return (result as { isError?: boolean }).isError === true;
}

const patches = () => calls.filter((c) => c.method === "PATCH");

beforeEach(() => {
  resetSharedStore();
  calls = [];
  patchStatus = 200;
  ticket = {
    id: 100,
    board: { id: 30, name: "Help Desk" },
    type: { id: 8, name: "Software" },
    subType: null,
  };
  lists = {
    "/service/boards/30/types": TYPES,
    "/service/boards/30/subtypes": SUBTYPES,
    "/service/boards/30/items": ITEMS,
  };
  patchResponse = () => ({
    id: 100,
    board: { id: 30, name: "Help Desk" },
    type: { id: 7, name: "Hardware", _info: {} },
    subType: { id: 20, name: "Printer", _info: {} },
    item: { id: 30, name: "Default", _info: {} },
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: { method?: string; body?: string }) => {
      const method = init?.method ?? "GET";
      calls.push({ url: input, method, body: init?.body });
      const path = new URL(input).pathname;
      if (method === "PATCH") {
        if (patchStatus !== 200) return json({ code: "InvalidObject", message: "bad combination" }, patchStatus);
        return json(patchResponse(init?.body ? JSON.parse(init.body) : undefined));
      }
      if (path === "/v4_6_release/apis/3.0/service/tickets/100" || path.endsWith("/service/tickets/100")) return json(ticket);
      const key = Object.keys(lists).find((k) => path.endsWith(k));
      if (key) return json(lists[key]);
      return json({ code: "NotFound", message: "not stubbed" }, 404);
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("resolveRef", () => {
  const rows = [...TYPES];
  const label = "board Help Desk (30)";

  it("matches a name ignoring case and outer spaces", () => {
    expect(resolveRef("type", "  hardware ", rows, label)).toEqual({ ok: true, ref: { id: 7, name: "Hardware" } });
  });

  it("matches an id", () => {
    expect(resolveRef("type", 8, rows, label)).toEqual({ ok: true, ref: { id: 8, name: "Software" } });
  });

  it("reads a digits-only string as an id when no name matches", () => {
    expect(resolveRef("type", "8", rows, label)).toEqual({ ok: true, ref: { id: 8, name: "Software" } });
  });

  it("refuses an inactive row, by name and by id", () => {
    const byName = resolveRef("type", "Retired", rows, label);
    const byId = resolveRef("type", 9, rows, label);
    expect(byName.ok).toBe(false);
    expect(byId.ok).toBe(false);
    expect(byName.ok === false && byName.error).toContain("inactive");
  });

  it("lists active candidates when nothing matches, leaving out inactive rows", () => {
    const out = resolveRef("type", "Network", rows, label);
    expect(out.ok).toBe(false);
    const text = out.ok === false ? out.error : "";
    expect(text).toContain("Hardware (7)");
    expect(text).toContain("Software (8)");
    expect(text).not.toContain("Retired");
  });

  it("refuses a name that matches two active rows and names the ids", () => {
    const out = resolveRef("item", "Toner", ITEMS, label);
    expect(out.ok).toBe(false);
    expect(out.ok === false && out.error).toContain("31, 32");
  });
});

describe("cw_categorize_ticket", () => {
  it("resolves names on the ticket's board and sends one PATCH", async () => {
    const client = await connect();
    const result = await client.callTool({
      name: "cw_categorize_ticket",
      arguments: { id: 100, type: "hardware", subType: "Printer", item: "Default" },
    });
    expect(isError(result)).toBe(false);

    expect(calls.some((c) => c.url.includes("/service/boards/30/types"))).toBe(true);
    expect(calls.some((c) => c.url.includes("/service/boards/30/subtypes"))).toBe(true);
    expect(calls.some((c) => c.url.includes("/service/boards/30/items"))).toBe(true);

    expect(patches()).toHaveLength(1);
    expect(JSON.parse(patches()[0].body!)).toEqual([
      { op: "replace", path: "type/id", value: 7 },
      { op: "replace", path: "subType/id", value: 20 },
      { op: "replace", path: "item/id", value: 30 },
    ]);

    const out = JSON.parse(textOf(result));
    expect(out).toEqual({
      ticketId: 100,
      board: { id: 30, name: "Help Desk" },
      changed: true,
      before: { type: { id: 8, name: "Software" }, subType: null, item: null },
      after: {
        type: { id: 7, name: "Hardware" },
        subType: { id: 20, name: "Printer" },
        item: { id: 30, name: "Default" },
      },
    });
  });

  it("reads only the lists for the fields that were passed", async () => {
    const client = await connect();
    await client.callTool({ name: "cw_categorize_ticket", arguments: { id: 100, item: 30 } });
    expect(calls.some((c) => c.url.includes("/types"))).toBe(false);
    expect(calls.some((c) => c.url.includes("/subtypes"))).toBe(false);
    expect(JSON.parse(patches()[0].body!)).toEqual([{ op: "replace", path: "item/id", value: 30 }]);
  });

  it("sends nothing when the ticket already has the requested value", async () => {
    const client = await connect();
    const result = await client.callTool({ name: "cw_categorize_ticket", arguments: { id: 100, type: "Software" } });
    expect(isError(result)).toBe(false);
    expect(patches()).toHaveLength(0);
    const out = JSON.parse(textOf(result));
    expect(out.changed).toBe(false);
    expect(out.note).toContain("Nothing was sent");
  });

  it("sends only the fields that differ", async () => {
    const client = await connect();
    await client.callTool({ name: "cw_categorize_ticket", arguments: { id: 100, type: "Software", subType: 21 } });
    expect(JSON.parse(patches()[0].body!)).toEqual([{ op: "replace", path: "subType/id", value: 21 }]);
  });

  it("dryRun reads and writes nothing", async () => {
    const client = await connect();
    const result = await client.callTool({
      name: "cw_categorize_ticket",
      arguments: { id: 100, type: "Hardware", dryRun: true },
    });
    expect(patches()).toHaveLength(0);
    const out = JSON.parse(textOf(result));
    expect(out).toMatchObject({ dryRun: true, changed: false, after: { type: { id: 7 } } });
  });

  it("sends nothing and lists valid values when a name is not on the board", async () => {
    const client = await connect();
    const result = await client.callTool({
      name: "cw_categorize_ticket",
      arguments: { id: 100, type: "Hardware", subType: "Toaster" },
    });
    expect(isError(result)).toBe(true);
    expect(patches()).toHaveLength(0);
    const text = textOf(result);
    expect(text).toContain('subType "Toaster" was not found');
    expect(text).toContain("Printer (20)");
    expect(text).toContain("Nothing was sent");
  });

  it("reports every unresolved field in one error", async () => {
    const client = await connect();
    const result = await client.callTool({
      name: "cw_categorize_ticket",
      arguments: { id: 100, type: "Nope", item: "Nada" },
    });
    expect(isError(result)).toBe(true);
    expect(textOf(result)).toContain('type "Nope"');
    expect(textOf(result)).toContain('item "Nada"');
    expect(patches()).toHaveLength(0);
  });

  it("requires at least one of type, subType, item", async () => {
    const client = await connect();
    const result = await client.callTool({ name: "cw_categorize_ticket", arguments: { id: 100 } });
    expect(isError(result)).toBe(true);
    expect(calls).toHaveLength(0);
  });

  it("returns an error and no PATCH when the ticket cannot be read", async () => {
    const client = await connect();
    const result = await client.callTool({ name: "cw_categorize_ticket", arguments: { id: 999, type: "Hardware" } });
    expect(isError(result)).toBe(true);
    expect(textOf(result)).toContain("Could not read ticket 999");
    expect(patches()).toHaveLength(0);
  });

  it("passes on a ConnectWise rejection of the PATCH", async () => {
    patchStatus = 400;
    const client = await connect();
    const result = await client.callTool({ name: "cw_categorize_ticket", arguments: { id: 100, type: "Hardware" } });
    expect(isError(result)).toBe(true);
    expect(textOf(result)).toContain("was not categorized");
  });

  it("warns when ConnectWise returns a different value than requested", async () => {
    patchResponse = () => ({ id: 100, type: { id: 8, name: "Software" } });
    const client = await connect();
    const result = await client.callTool({ name: "cw_categorize_ticket", arguments: { id: 100, type: "Hardware" } });
    const out = JSON.parse(textOf(result));
    expect(out.after.type).toEqual({ id: 8, name: "Software" });
    expect(out.warnings[0]).toContain("not the requested value");
  });

  it("is classified as a write tool by the guard", () => {
    expect(classifyTool("cw_categorize_ticket")).toBe("write");
  });
});

describe("board lookup tools", () => {
  const cases: [string, string][] = [
    ["cw_list_board_types", "/service/boards/30/types"],
    ["cw_list_board_subtypes", "/service/boards/30/subtypes"],
    ["cw_list_board_items", "/service/boards/30/items"],
  ];

  it.each(cases)("%s calls %s with short default fields", async (name, path) => {
    const client = await connect();
    await client.callTool({ name, arguments: { boardId: 30 } });
    const url = new URL(calls.find((c) => c.url.includes(path))!.url);
    expect(url.searchParams.get("fields")).toBe("id,name,inactiveFlag");
    expect(url.searchParams.get("pageSize")).toBe("100");
  });

  it("passes conditions and a caller's fields through", async () => {
    const client = await connect();
    await client.callTool({
      name: "cw_list_board_items",
      arguments: { boardId: 30, conditions: "name='Default'", fields: "id,name" },
    });
    const url = new URL(calls.find((c) => c.url.includes("/items"))!.url);
    expect(url.searchParams.get("conditions")).toBe("name='Default'");
    expect(url.searchParams.get("fields")).toBe("id,name");
  });

  it("are read tools, so a read-level caller may use them", () => {
    for (const [name] of cases) expect(classifyTool(name)).toBe("read");
  });

  it("are listed with boardId required", async () => {
    const client = await connect();
    const { tools } = await client.listTools();
    for (const [name] of cases) {
      const tool = tools.find((t) => t.name === name)!;
      expect(tool.inputSchema.required).toContain("boardId");
      expect(tool.annotations?.readOnlyHint).toBe(true);
    }
  });
});
