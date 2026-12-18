/**
 * cw_nudge_ticket (added 2026-12-18). ConnectWise is stubbed at global fetch:
 * these tests prove the requests the tool builds and the order it sends them,
 * not what Manage does with them. The Manage behavior the design relies on was
 * observed live on 2026-12-18 (knowledge base, Platforms\ConnectWise-Manage.md).
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createMcpServer } from "../mcp-server.js";
import { resetSharedStore } from "../pii/index.js";
import { classifyTool } from "../guard/policy.js";
import { NUDGE_MARKER_PREFIX, pickRecipients, recentlyNudged } from "../tools/nudge.js";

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
let ticket: unknown;
let entries: unknown[];
let notes: unknown[];
let patchFailFor: Set<number>;
let notePostStatus: number;

function entry(id: number, memberId: number, name: string, extra: Record<string, unknown> = {}) {
  return { id, doneFlag: false, member: { id: memberId, name }, type: { id: 4, identifier: "S" }, ...extra };
}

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

const writes = () => calls.filter((c) => c.method !== "GET");

beforeEach(() => {
  resetSharedStore();
  calls = [];
  ticket = { id: 500, closedFlag: false };
  entries = [entry(11, 168, "Tech A"), entry(12, 201, "Tech B")];
  notes = [];
  patchFailFor = new Set();
  notePostStatus = 200;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: { method?: string; body?: unknown }) => {
      const method = init?.method ?? "GET";
      calls.push({ url: input, method, body: typeof init?.body === "string" ? init.body : undefined });
      const path = new URL(input).pathname;
      if (method === "GET" && path.endsWith("/service/tickets/500")) return json(ticket);
      if (method === "GET" && path.endsWith("/schedule/entries")) return json(entries);
      if (method === "GET" && path.endsWith("/service/tickets/500/notes")) return json(notes);
      if (method === "POST" && path.endsWith("/service/tickets/500/notes")) {
        return notePostStatus === 200 ? json({ id: 9001 }) : json({ code: "Bad", message: "rejected" }, notePostStatus);
      }
      const m = path.match(/\/schedule\/entries\/(\d+)$/);
      if (method === "PATCH" && m) {
        const id = Number(m[1]);
        if (patchFailFor.has(id)) return json({ code: "Bad", message: "patch rejected" }, 400);
        return json({ id, notifyResource: true, notificationSent: true });
      }
      return json({ code: "NotFound", message: `unexpected ${method} ${path}` }, 404);
    }),
  );
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("cw_nudge_ticket", () => {
  it("is a write tool, not read", () => {
    expect(classifyTool("cw_nudge_ticket")).toBe("write");
  });

  it("one member: posts the internal note first, then patches only that member's entry", async () => {
    const client = await connect();
    const result = await client.callTool({
      name: "cw_nudge_ticket",
      arguments: { ticketId: 500, memberId: 201, message: "Where are we on this?" },
    });
    expect(isError(result)).toBe(false);

    const w = writes();
    expect(w.map((c) => c.method)).toEqual(["POST", "PATCH"]);
    expect(w[0].url).toContain("/service/tickets/500/notes");
    const note = JSON.parse(w[0].body!);
    expect(note).toMatchObject({ internalAnalysisFlag: true, processNotifications: false });
    expect(note).not.toHaveProperty("detailDescriptionFlag");
    expect(note).not.toHaveProperty("customerUpdatedFlag");
    expect(note.text).toContain("Status request for: Tech B.");
    expect(note.text).toContain("Where are we on this?");
    expect(note.text).toContain(`${NUDGE_MARKER_PREFIX}201]`);

    expect(w[1].url).toContain("/schedule/entries/12");
    expect(JSON.parse(w[1].body!)).toEqual([{ op: "replace", path: "notifyResource", value: true }]);

    const out = JSON.parse(textOf(result));
    expect(out).toMatchObject({ noteId: 9001, posted: true, failed: [] });
    expect(out.sent).toEqual([{ memberId: 201, name: "Tech B", scheduleEntryId: 12, notificationSent: true }]);
  });

  it("allResources: one note naming everyone, one patch per member", async () => {
    entries.push(entry(13, 168, "Tech A", { doneFlag: true }));
    const client = await connect();
    const result = await client.callTool({ name: "cw_nudge_ticket", arguments: { ticketId: 500, allResources: true } });
    expect(isError(result)).toBe(false);
    const w = writes();
    expect(w.filter((c) => c.method === "POST")).toHaveLength(1);
    const patched = w.filter((c) => c.method === "PATCH").map((c) => c.url.split("/").pop());
    // Member 168 has an open entry (11) and a done one (13): the open one wins.
    expect(patched).toEqual(["11", "12"]);
    expect(JSON.parse(w[0].body!).text).toContain(`${NUDGE_MARKER_PREFIX}168,201]`);
  });

  it("dryRun reads only and writes nothing", async () => {
    const client = await connect();
    const result = await client.callTool({
      name: "cw_nudge_ticket",
      arguments: { ticketId: 500, allResources: true, dryRun: true },
    });
    expect(isError(result)).toBe(false);
    expect(writes()).toHaveLength(0);
    const out = JSON.parse(textOf(result));
    expect(out.dryRun).toBe(true);
    expect(out.recipients).toHaveLength(2);
    expect(out.noteText).toContain("Status request for: Tech A, Tech B.");
  });

  it("refuses without exactly one target", async () => {
    const client = await connect();
    for (const args of [{ ticketId: 500 }, { ticketId: 500, memberId: 168, allResources: true }, { ticketId: 500, allResources: false }]) {
      const result = await client.callTool({ name: "cw_nudge_ticket", arguments: args });
      expect(isError(result)).toBe(true);
    }
    expect(calls).toHaveLength(0);
  });

  it("refuses a member who is not a resource, and writes nothing", async () => {
    const client = await connect();
    const result = await client.callTool({ name: "cw_nudge_ticket", arguments: { ticketId: 500, memberId: 999 } });
    expect(isError(result)).toBe(true);
    expect(textOf(result)).toContain("not a resource");
    expect(writes()).toHaveLength(0);
  });

  it("refuses a closed ticket and a ticket with no entries", async () => {
    const client = await connect();
    ticket = { id: 500, closedFlag: true };
    let result = await client.callTool({ name: "cw_nudge_ticket", arguments: { ticketId: 500, allResources: true } });
    expect(isError(result)).toBe(true);
    ticket = { id: 500, closedFlag: false };
    entries = [];
    result = await client.callTool({ name: "cw_nudge_ticket", arguments: { ticketId: 500, allResources: true } });
    expect(isError(result)).toBe(true);
    expect(writes()).toHaveLength(0);
  });

  it("skips members nudged within the cooldown, read from recent notes", async () => {
    notes = [{ id: 1, text: `Status request for: Tech A.\n${NUDGE_MARKER_PREFIX}168]`, _info: { dateEntered: new Date().toISOString() } }];
    const client = await connect();
    const result = await client.callTool({ name: "cw_nudge_ticket", arguments: { ticketId: 500, allResources: true } });
    const out = JSON.parse(textOf(result));
    expect(out.sent.map((s: { memberId: number }) => s.memberId)).toEqual([201]);
    expect(out.skipped.map((s: { memberId: number }) => s.memberId)).toEqual([168]);
  });

  it("all recipients in cooldown: nothing posted, isError", async () => {
    notes = [{ id: 1, text: `${NUDGE_MARKER_PREFIX}168,201]`, _info: { dateEntered: new Date().toISOString() } }];
    const client = await connect();
    const result = await client.callTool({ name: "cw_nudge_ticket", arguments: { ticketId: 500, allResources: true } });
    expect(isError(result)).toBe(true);
    expect(writes()).toHaveLength(0);
  });

  it("note failure stops before any email", async () => {
    notePostStatus = 400;
    const client = await connect();
    const result = await client.callTool({ name: "cw_nudge_ticket", arguments: { ticketId: 500, allResources: true } });
    expect(isError(result)).toBe(true);
    expect(calls.filter((c) => c.method === "PATCH")).toHaveLength(0);
  });

  it("one failed patch does not stop the others and is reported", async () => {
    patchFailFor = new Set([11]);
    const client = await connect();
    const result = await client.callTool({ name: "cw_nudge_ticket", arguments: { ticketId: 500, allResources: true } });
    expect(isError(result)).toBe(false);
    const out = JSON.parse(textOf(result));
    expect(out.failed.map((f: { memberId: number }) => f.memberId)).toEqual([168]);
    expect(out.sent.map((s: { memberId: number }) => s.memberId)).toEqual([201]);
  });
});

describe("nudge helpers", () => {
  it("pickRecipients drops non-Service entries and entries without a member", () => {
    const picked = pickRecipients([
      entry(1, 5, "A"),
      { id: 2, member: { id: 6, name: "B" }, type: { identifier: "P" } },
      { id: 3 },
    ]);
    expect(picked).toEqual([{ memberId: 5, name: "A", scheduleEntryId: 1 }]);
  });

  it("recentlyNudged ignores notes older than the window and treats undated ones as recent", () => {
    const now = new Date("2026-12-18T12:00:00Z");
    const old = { text: `${NUDGE_MARKER_PREFIX}1]`, _info: { dateEntered: "2026-12-18T10:00:00Z" } };
    const fresh = { text: `${NUDGE_MARKER_PREFIX}2]`, _info: { dateEntered: "2026-12-18T11:30:00Z" } };
    const undated = { text: `${NUDGE_MARKER_PREFIX}3]` };
    expect([...recentlyNudged([old, fresh, undated], now, 60)].sort()).toEqual([2, 3]);
  });
});
