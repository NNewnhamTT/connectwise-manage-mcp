/**
 * cw_categorize_ticket: set a service ticket's type, subType and item in one call.
 *
 * Purpose: cw_update_ticket takes raw JSON Patch, so a caller has to build paths and
 * look up ids by hand. This tool takes names or ids, checks each against the lists
 * on the ticket's own board, sends one PATCH, and returns a short before/after.
 *
 * Parameters: id (ticket); at least one of type, subType, item (a name or an id each);
 * optional dryRun (reads only, writes nothing).
 *
 * Required permissions: Manage API member with service ticket edit. MCP access level
 * write; under a write policy the tool must be listed in the policy file (default deny).
 *
 * How to test: npx vitest run src/__tests__/ticket-categorize.test.ts (fetch is stubbed,
 * no live calls). Live: dryRun=true first, then one internal test ticket.
 *
 * Rollback: set the previous values back (the result's `before` block holds them),
 * with this tool or with cw_update_ticket.
 *
 * Re-run safety: a field that already has the requested value is not sent, so a
 * repeat call changes nothing.
 *
 * UNVERIFIED against a live instance (2026-12-22):
 * - ASSUMPTION: GET /service/boards/{id}/types|subtypes|items return rows with
 *   id, name and inactiveFlag. A row without inactiveFlag counts as active.
 * - ASSUMPTION: PATCH ops `replace` on `type/id`, `subType/id` and `item/id` work.
 *   The site write policy already allows those paths for cw_update_ticket.
 * - This tool does not check which subType belongs to which type. ConnectWise
 *   decides that and its error is passed on.
 */

import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { CwManageClient } from "../api-client.js";

export type CategoryField = "type" | "subType" | "item";

/** URL segment under /service/boards/{id}/ for each field. */
const LIST_PATH: Record<CategoryField, string> = { type: "types", subType: "subtypes", item: "items" };
const FIELD_ORDER: CategoryField[] = ["type", "subType", "item"];
/** CW Manage maximum page size; a board's type lists are far smaller. */
const LIST_PAGE_SIZE = 1000;
const CANDIDATE_LIMIT = 30;

export interface BoardRow {
  id?: number;
  name?: string;
  inactiveFlag?: boolean;
}

export interface Ref {
  id: number;
  name: string | null;
}

export type Resolved = { ok: true; ref: Ref } | { ok: false; error: string };

function candidates(rows: BoardRow[]): string {
  const active = rows.filter((r) => r.inactiveFlag !== true && typeof r.id === "number");
  if (active.length === 0) return "(none)";
  const shown = active.slice(0, CANDIDATE_LIMIT).map((r) => `${r.name ?? "(no name)"} (${r.id})`);
  const more = active.length > CANDIDATE_LIMIT ? `, and ${active.length - CANDIDATE_LIMIT} more` : "";
  return shown.join(", ") + more;
}

/**
 * Finds `input` (a name or an id) in one board list. A name is matched exactly,
 * ignoring case and outer spaces. A string of digits that matches no name is read as an id.
 * Inactive rows are never chosen. Errors say what was tried and list active candidates.
 */
export function resolveRef(field: CategoryField, input: string | number, rows: BoardRow[], boardLabel: string): Resolved {
  const usable = rows.filter((r): r is BoardRow & { id: number } => typeof r.id === "number");
  const label = field === "subType" ? "subType" : field;

  const byId = (id: number): Resolved => {
    const row = usable.find((r) => r.id === id);
    if (!row) return { ok: false, error: `${label} id ${id} is not on ${boardLabel}. Active ${label} values: ${candidates(rows)}` };
    if (row.inactiveFlag === true) return { ok: false, error: `${label} id ${id} (${row.name ?? "no name"}) is inactive on ${boardLabel}.` };
    return { ok: true, ref: { id, name: row.name ?? null } };
  };

  if (typeof input === "number") return byId(input);

  const wanted = input.trim().toLowerCase();
  const named = usable.filter((r) => (r.name ?? "").trim().toLowerCase() === wanted);
  if (named.length > 0) {
    const active = named.filter((r) => r.inactiveFlag !== true);
    if (active.length === 1) return { ok: true, ref: { id: active[0].id, name: active[0].name ?? null } };
    if (active.length === 0) return { ok: false, error: `${label} "${input.trim()}" is inactive on ${boardLabel}.` };
    return {
      ok: false,
      error: `${label} "${input.trim()}" matches ${active.length} active rows on ${boardLabel} (ids ${active.map((r) => r.id).join(", ")}). Pass the id instead.`,
    };
  }
  if (/^\d+$/.test(wanted)) return byId(Number(wanted));
  return { ok: false, error: `${label} "${input.trim()}" was not found on ${boardLabel}. Active ${label} values: ${candidates(rows)}` };
}

interface TicketRow {
  id?: number;
  board?: { id?: number; name?: string };
  type?: { id?: number; name?: string } | null;
  subType?: { id?: number; name?: string } | null;
  item?: { id?: number; name?: string } | null;
}

function refOf(value: { id?: number; name?: string } | null | undefined): Ref | null {
  return value && typeof value.id === "number" ? { id: value.id, name: value.name ?? null } : null;
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function fail(text: string) {
  return { content: [{ type: "text" as const, text }], isError: true as const };
}

function ok(payload: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(payload, null, 2) }] };
}

const refInput = z.union([z.number().int().positive(), z.string().min(1)]);

export function registerTicketCategorizeTools(server: McpServer, client: CwManageClient) {
  server.registerTool(
    "cw_categorize_ticket",
    {
      description:
        "Set a service ticket's type, subType and item in one call. Give each as a name or an id; at least one is required. Each value is checked against the lists on the ticket's own board (see cw_list_board_types, cw_list_board_subtypes, cw_list_board_items), then one PATCH is sent. Nothing is sent if any value is not found, is inactive, or matches more than one row; the error lists the valid values. A field that already has the requested value is left alone. Returns a short before/after for the fields you passed, not the whole ticket. ConnectWise decides which subType and item are valid under which type, and its error is passed on. Use dryRun=true to see the before/after without writing. To clear or change other fields, use cw_update_ticket.",
      inputSchema: {
        id: z.number().int().positive().describe("Service ticket ID"),
        type: refInput.optional().describe("Ticket type: name (case-insensitive, exact) or id, from the ticket's board."),
        subType: refInput.optional().describe("Ticket subType: name or id, from the ticket's board."),
        item: refInput.optional().describe("Ticket item: name or id, from the ticket's board."),
        dryRun: z.boolean().optional().describe("true returns the planned before/after and writes nothing (default false)."),
      },
    },
    async ({ id, type, subType, item, dryRun }) => {
      const wanted: Partial<Record<CategoryField, string | number>> = {};
      if (type !== undefined) wanted.type = type;
      if (subType !== undefined) wanted.subType = subType;
      if (item !== undefined) wanted.item = item;
      const fields = FIELD_ORDER.filter((f) => wanted[f] !== undefined);
      if (fields.length === 0) return fail("Give at least one of type, subType or item. Nothing was sent.");

      let ticket: TicketRow;
      try {
        ticket = await client.get<TicketRow>(`/service/tickets/${id}`, {
          fields: "id,board/id,board/name,type/id,type/name,subType/id,subType/name,item/id,item/name",
        });
      } catch (err: unknown) {
        return fail(`Could not read ticket ${id}: ${errorText(err)}. Nothing was sent.`);
      }
      const boardId = ticket?.board?.id;
      if (typeof boardId !== "number") return fail(`Ticket ${id} has no board in the response, so its lists cannot be checked. Nothing was sent.`);
      const board: Ref = { id: boardId, name: ticket.board?.name ?? null };
      const boardLabel = `board ${board.name ?? boardId} (${boardId})`;

      // Look up only the lists that were asked for.
      const resolved: Partial<Record<CategoryField, Ref>> = {};
      const problems: string[] = [];
      for (const field of fields) {
        let rows: BoardRow[];
        try {
          rows = await client.get<BoardRow[]>(`/service/boards/${boardId}/${LIST_PATH[field]}`, {
            fields: "id,name,inactiveFlag",
            pageSize: LIST_PAGE_SIZE,
          });
        } catch (err: unknown) {
          return fail(`Could not read the ${field} list for ${boardLabel}: ${errorText(err)}. Nothing was sent.`);
        }
        const result = resolveRef(field, wanted[field] as string | number, Array.isArray(rows) ? rows : [], boardLabel);
        if (result.ok) resolved[field] = result.ref;
        else problems.push(result.error);
      }
      if (problems.length > 0) {
        return fail(`${problems.join("\n")}\nNothing was sent.`);
      }

      const before: Record<string, Ref | null> = {};
      const planned: Record<string, Ref | null> = {};
      const operations: { op: "replace"; path: string; value: number }[] = [];
      for (const field of fields) {
        const current = refOf(ticket[field]);
        const target = resolved[field] as Ref;
        before[field] = current;
        planned[field] = target;
        if (current?.id !== target.id) operations.push({ op: "replace", path: `${field}/id`, value: target.id });
      }

      if (operations.length === 0) {
        return ok({ ticketId: id, board, changed: false, note: "Already set. Nothing was sent.", before, after: planned });
      }
      if (dryRun === true) {
        return ok({ ticketId: id, board, dryRun: true, changed: false, before, after: planned });
      }

      let patched: TicketRow | undefined;
      try {
        patched = await client.patch<TicketRow | undefined>(`/service/tickets/${id}`, operations);
      } catch (err: unknown) {
        return fail(`Ticket ${id} was not categorized: ${errorText(err)}`);
      }

      // Report what ConnectWise now holds when it answered with the ticket;
      // a workflow rule can change a value after the patch.
      const after: Record<string, Ref | null> = {};
      const warnings: string[] = [];
      for (const field of fields) {
        const returned = patched && typeof patched === "object" ? refOf(patched[field]) : null;
        after[field] = returned ?? planned[field];
        if (returned && returned.id !== (resolved[field] as Ref).id) {
          warnings.push(`${field} is now ${returned.name ?? returned.id}, not the requested value. A ConnectWise rule may have changed it.`);
        }
      }
      return ok({ ticketId: id, board, changed: true, before, after, ...(warnings.length ? { warnings } : {}) });
    },
  );
}
