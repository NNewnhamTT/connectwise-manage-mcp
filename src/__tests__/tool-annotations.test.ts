/**
 * Every tool lists a title and read/write hints, through the plain server and
 * through the PII and guard wrappers. A tool missing from the table in
 * tool-annotations.ts fails here, so a new tool has to be classified.
 */

import { describe, it, expect, afterEach } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { vi } from "vitest";
import { createMcpServer } from "../mcp-server.js";
import { resetSharedStore } from "../pii/index.js";
import { TOOL_CLASSES } from "../tool-annotations.js";

const CONFIG = {
  baseUrl: "https://cw.example.com",
  companyId: "acme",
  publicKey: "pub-key-test",
  privateKey: "priv-key-test",
  clientId: "cid",
};

type ListedTool = {
  name: string;
  title?: string;
  annotations?: {
    title?: string;
    readOnlyHint?: boolean;
    destructiveHint?: boolean;
    idempotentHint?: boolean;
    openWorldHint?: boolean;
  };
};

async function listTools(config: typeof CONFIG | null = CONFIG): Promise<ListedTool[]> {
  const server = createMcpServer(config ?? undefined);
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "0" });
  await Promise.all([server.connect(a), client.connect(b)]);
  const res = await client.listTools();
  return res.tools as ListedTool[];
}

afterEach(() => {
  vi.unstubAllEnvs();
  resetSharedStore();
});

function checkAll(tools: ListedTool[]): void {
  expect(tools.length).toBeGreaterThan(90);
  for (const tool of tools) {
    const entry = TOOL_CLASSES.get(tool.name);
    expect(entry, `${tool.name} is missing from the table in src/tool-annotations.ts`).toBeDefined();
    expect(typeof tool.title, `${tool.name} title`).toBe("string");
    expect(tool.title!.length, `${tool.name} title`).toBeGreaterThan(0);
    expect(tool.annotations?.title, `${tool.name} annotations.title`).toBe(tool.title);
    expect(typeof tool.annotations?.readOnlyHint, `${tool.name} readOnlyHint`).toBe("boolean");
    expect(tool.annotations?.openWorldHint, `${tool.name} openWorldHint`).toBeUndefined();

    if (entry!.class === "read") {
      expect(tool.annotations?.readOnlyHint, tool.name).toBe(true);
      expect(tool.annotations?.idempotentHint, tool.name).toBe(true);
    } else {
      expect(tool.annotations?.readOnlyHint, tool.name).toBe(false);
      expect(typeof tool.annotations?.destructiveHint, `${tool.name} destructiveHint`).toBe("boolean");
      expect(tool.annotations?.destructiveHint, tool.name).toBe(entry!.class === "modify");
    }
  }
  // The table has no stale names.
  const listed = new Set(tools.map((t) => t.name));
  for (const name of TOOL_CLASSES.keys()) expect(listed.has(name), `${name} in table but not registered`).toBe(true);
}

describe("tool annotations", () => {
  it("every tool has a title and read/write hints", async () => {
    checkAll(await listTools());
  });

  it("survives the PII wrapper", async () => {
    vi.stubEnv("PII_MODE", "on");
    vi.stubEnv("PII_KEY", "e2e-test-key-not-a-secret");
    checkAll(await listTools());
  });

  it("survives the guard and PII wrappers together", async () => {
    vi.stubEnv("PII_MODE", "on");
    vi.stubEnv("PII_KEY", "e2e-test-key-not-a-secret");
    vi.stubEnv("MCP_AUDIT", "on");
    vi.stubEnv("MCP_POLICY", "admin");
    checkAll(await listTools());
  });

  it("annotates the diagnostic tool when no credentials are set", async () => {
    vi.stubEnv("CW_MANAGE_COMPANY_ID", "");
    vi.stubEnv("CW_MANAGE_PUBLIC_KEY", "");
    vi.stubEnv("CW_MANAGE_PRIVATE_KEY", "");
    vi.stubEnv("CW_MANAGE_CLIENT_ID", "");
    const tools = await listTools(null);
    expect(tools.map((t) => t.name)).toEqual(["cw_test_connection"]);
    expect(tools[0].title).toBe("Test ConnectWise connection");
    expect(tools[0].annotations).toMatchObject({ readOnlyHint: true, idempotentHint: true });
  });

  it("classifies known tools", async () => {
    const byName = Object.fromEntries((await listTools()).map((t) => [t.name, t.annotations]));
    expect(byName.cw_search_tickets).toMatchObject({ readOnlyHint: true, idempotentHint: true });
    expect(byName.cw_get_ticket_count).toMatchObject({ readOnlyHint: true });
    expect(byName.cw_create_ticket).toMatchObject({ readOnlyHint: false, destructiveHint: false });
    expect(byName.cw_add_ticket_note).toMatchObject({ readOnlyHint: false, destructiveHint: false });
    expect(byName.cw_upload_document).toMatchObject({ readOnlyHint: false, destructiveHint: false });
    expect(byName.cw_update_ticket).toMatchObject({ readOnlyHint: false, destructiveHint: true });
    // dryRun does not make a write tool read-only.
    expect(byName.cw_update_agreement_addition).toMatchObject({ readOnlyHint: false, destructiveHint: true });
    expect(byName.cw_update_invoice).toMatchObject({ readOnlyHint: false, destructiveHint: true });
    expect(byName.cw_delete_time_entry).toMatchObject({ readOnlyHint: false, destructiveHint: true });
    expect(byName.cw_close_adjustment).toMatchObject({ readOnlyHint: false, destructiveHint: true });
  });
});
