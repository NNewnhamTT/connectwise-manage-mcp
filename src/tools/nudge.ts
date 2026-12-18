/**
 * cw_nudge_ticket: ask a ticket's resources for a status update, inside ConnectWise.
 *
 * Purpose: post one internal note that carries the request, then make ConnectWise
 * email each chosen resource by setting `notifyResource=true` on that member's
 * Service schedule entry for the ticket.
 *
 * Why this shape (live test on an internal ticket, 2026-12-18, see the knowledge base
 * Platforms\ConnectWise-Manage.md "Live test of notifyResource"):
 * - The notifyResource email carries the assignment only, never ticket notes.
 *   So the message lives in the internal note, posted FIRST.
 * - PATCH notifyResource=true re-sends every time, even when it is already true.
 *   So a nudge reuses the member's existing entry; it never creates a booking.
 * - The note is internal (internalAnalysisFlag=true) with processNotifications=false,
 *   so the note itself emails nobody. The ticket's automaticEmail* flags are never
 *   read or changed. The contact and CC lists cannot receive anything from this tool.
 *
 * Parameters: ticketId; exactly one of memberId or allResources=true; optional
 * message; optional dryRun (reads only, writes nothing).
 *
 * Required permissions: Manage API member with service ticket note add and
 * schedule entry edit. MCP access level write; under a write policy the tool must
 * be listed in the policy file (default deny).
 *
 * How to test: npx vitest run src/__tests__/nudge.test.ts (fetch is stubbed, no live
 * calls). Live: dryRun=true first on an internal test ticket.
 *
 * Rollback: the note can be deleted in the CW UI. A sent email cannot be recalled.
 * notifyResource stays true on the entry, which is the same state the CW UI leaves.
 *
 * Re-run safety: a cooldown refuses a second nudge to the same member on the same
 * ticket within NUDGE_COOLDOWN_MINUTES, read from the ticket's own notes. No server state.
 */

import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { CwManageClient } from "../api-client.js";
import { buildTicketNoteBody } from "./note-payload.js";

export const NUDGE_COOLDOWN_MINUTES = 60;
/** Marker line at the end of every nudge note. The cooldown reads it back. */
export const NUDGE_MARKER_PREFIX = "[ticket-nudge members=";
const NOTES_LOOKBACK = 50;

interface ScheduleEntry {
  id: number;
  doneFlag?: boolean;
  member?: { id?: number; name?: string; identifier?: string };
  type?: { id?: number; identifier?: string };
}

interface Recipient {
  memberId: number;
  name: string;
  scheduleEntryId: number;
}

interface NoteRow {
  id?: number;
  text?: string;
  dateCreated?: string;
  _info?: { dateEntered?: string };
}

/** One recipient per member: prefer an open entry, then the newest. */
export function pickRecipients(entries: ScheduleEntry[]): Recipient[] {
  const byMember = new Map<number, ScheduleEntry>();
  for (const entry of entries) {
    const memberId = entry.member?.id;
    if (typeof memberId !== "number") continue;
    // Service entries only. The search is already scoped to the ticket id, but a
    // project ticket or activity can share the numeric id with another type.
    if (entry.type?.identifier !== undefined && entry.type.identifier.toUpperCase() !== "S") continue;
    const current = byMember.get(memberId);
    if (!current) {
      byMember.set(memberId, entry);
      continue;
    }
    const currentOpen = current.doneFlag !== true;
    const entryOpen = entry.doneFlag !== true;
    if ((entryOpen && !currentOpen) || (entryOpen === currentOpen && entry.id > current.id)) {
      byMember.set(memberId, entry);
    }
  }
  return [...byMember.entries()]
    .map(([memberId, entry]) => ({
      memberId,
      name: entry.member?.name ?? entry.member?.identifier ?? `member ${memberId}`,
      scheduleEntryId: entry.id,
    }))
    .sort((a, b) => a.memberId - b.memberId);
}

export function buildNudgeNoteText(recipients: Recipient[], message?: string): string {
  const names = recipients.map((r) => r.name).join(", ");
  const lines = [`Status request for: ${names}.`];
  const trimmed = message?.trim();
  if (trimmed) lines.push("", trimmed);
  lines.push("", "Please add an update to this ticket.");
  lines.push(`${NUDGE_MARKER_PREFIX}${recipients.map((r) => r.memberId).join(",")}]`);
  return lines.join("\n");
}

/** Member ids named in nudge notes entered within the cooldown window. */
export function recentlyNudged(notes: NoteRow[], now: Date, cooldownMinutes: number): Set<number> {
  const out = new Set<number>();
  const cutoff = now.getTime() - cooldownMinutes * 60_000;
  for (const note of notes) {
    const text = note.text ?? "";
    const start = text.lastIndexOf(NUDGE_MARKER_PREFIX);
    if (start < 0) continue;
    // ASSUMPTION: service notes carry their creation time in _info.dateEntered
    // (seen on /allNotes, 2026-10-27) or dateCreated. A note without either is
    // treated as recent, so the cooldown errs toward refusing.
    const stamp = note._info?.dateEntered ?? note.dateCreated;
    const when = stamp ? Date.parse(stamp) : Number.NaN;
    if (!Number.isNaN(when) && when < cutoff) continue;
    const end = text.indexOf("]", start);
    if (end < 0) continue;
    for (const part of text.slice(start + NUDGE_MARKER_PREFIX.length, end).split(",")) {
      const id = Number(part.trim());
      if (Number.isInteger(id) && id > 0) out.add(id);
    }
  }
  return out;
}

function fail(text: string) {
  return { content: [{ type: "text" as const, text }], isError: true as const };
}

function ok(payload: unknown, isError = false) {
  const result = { content: [{ type: "text" as const, text: JSON.stringify(payload, null, 2) }] };
  return isError ? { ...result, isError: true as const } : result;
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function registerNudgeTools(server: McpServer, client: CwManageClient) {
  server.registerTool(
    "cw_nudge_ticket",
    {
      description:
        "Ask a service ticket's resources for a status update. Posts one internal-only note (internalAnalysisFlag true, processNotifications false) that carries the request, then has ConnectWise email each chosen member by setting notifyResource=true on that member's existing Service schedule entry for the ticket. The CW email carries the assignment only, not the note, so the note is what the member reads on the ticket. Target exactly one of: memberId (one member, who must already be a resource on the ticket) or allResources=true (every member with a Service schedule entry on the ticket). Never creates schedule entries, never changes the ticket or its automaticEmail* settings, and never emails the ticket contact or CC list. Refuses closed tickets, and refuses a member nudged on this ticket within the last " +
        `${NUDGE_COOLDOWN_MINUTES} minutes. Use dryRun=true to see the note text and recipients without writing anything. An email that was sent cannot be recalled.`,
      inputSchema: {
        ticketId: z.number().int().positive().describe("Service ticket ID"),
        memberId: z
          .number()
          .int()
          .positive()
          .optional()
          .describe("Nudge this one member. Must already have a Service schedule entry on the ticket. Do not combine with allResources."),
        allResources: z
          .boolean()
          .optional()
          .describe("true nudges every member with a Service schedule entry on the ticket. Do not combine with memberId."),
        message: z
          .string()
          .max(2000)
          .optional()
          .describe("Optional text added to the internal note under the status request line."),
        dryRun: z
          .boolean()
          .optional()
          .describe("true returns the planned note and recipients and writes nothing (default false)."),
      },
    },
    async ({ ticketId, memberId, allResources, message, dryRun }) => {
      if ((memberId === undefined) === (allResources !== true)) {
        return fail("Give exactly one target: memberId, or allResources=true.");
      }

      let ticket: { id?: number; closedFlag?: boolean };
      let entries: ScheduleEntry[];
      let notes: NoteRow[];
      try {
        ticket = await client.get(`/service/tickets/${ticketId}`, { fields: "id,closedFlag" });
        entries = await client.get<ScheduleEntry[]>("/schedule/entries", {
          conditions: `objectId=${ticketId}`,
          fields: "id,doneFlag,member/id,member/name,member/identifier,type/id,type/identifier",
          pageSize: 1000,
        });
        notes = await client.get<NoteRow[]>(`/service/tickets/${ticketId}/notes`, {
          orderBy: "id desc",
          pageSize: NOTES_LOOKBACK,
        });
      } catch (err: unknown) {
        return fail(`Could not read ticket ${ticketId}: ${errorText(err)}`);
      }

      if (ticket?.closedFlag === true) {
        return fail(`Ticket ${ticketId} is closed. Nothing was posted or sent.`);
      }

      const resources = pickRecipients(Array.isArray(entries) ? entries : []);
      if (resources.length === 0) {
        return fail(`Ticket ${ticketId} has no Service schedule entries, so there is nobody to nudge. Assign a resource first.`);
      }

      let recipients = resources;
      if (memberId !== undefined) {
        recipients = resources.filter((r) => r.memberId === memberId);
        if (recipients.length === 0) {
          const list = resources.map((r) => `${r.name} (${r.memberId})`).join(", ");
          return fail(`Member ${memberId} is not a resource on ticket ${ticketId}. Resources: ${list}. Nothing was posted or sent.`);
        }
      }

      const cooled = recentlyNudged(Array.isArray(notes) ? notes : [], new Date(), NUDGE_COOLDOWN_MINUTES);
      const skipped = recipients.filter((r) => cooled.has(r.memberId));
      recipients = recipients.filter((r) => !cooled.has(r.memberId));
      const skippedReport = skipped.map((r) => ({
        memberId: r.memberId,
        name: r.name,
        reason: `nudged on this ticket within ${NUDGE_COOLDOWN_MINUTES} minutes`,
      }));
      if (recipients.length === 0) {
        return ok({ ticketId, posted: false, sent: [], skipped: skippedReport, note: "Nothing was posted or sent." }, true);
      }

      const noteText = buildNudgeNoteText(recipients, message);
      if (dryRun === true) {
        return ok({ ticketId, dryRun: true, noteText, recipients, skipped: skippedReport });
      }

      // 1. Internal note first: it carries the message the email does not.
      const body = buildTicketNoteBody({ text: noteText, internalAnalysisFlag: true, processNotifications: false });
      let noteId: number | undefined;
      try {
        const created = await client.post<{ id?: number }>(`/service/tickets/${ticketId}/notes`, body);
        noteId = created?.id;
      } catch (err: unknown) {
        return fail(`Internal note was not posted, so no email was sent: ${errorText(err)}`);
      }

      // 2. One notifyResource PATCH per member. A failure on one does not stop the rest.
      const sent: { memberId: number; name: string; scheduleEntryId: number; notificationSent: boolean | null }[] = [];
      const failed: { memberId: number; name: string; scheduleEntryId: number; error: string }[] = [];
      for (const r of recipients) {
        try {
          const updated = await client.patch<{ notificationSent?: boolean }>(`/schedule/entries/${r.scheduleEntryId}`, [
            { op: "replace", path: "notifyResource", value: true },
          ]);
          sent.push({ ...r, notificationSent: typeof updated?.notificationSent === "boolean" ? updated.notificationSent : null });
        } catch (err: unknown) {
          failed.push({ ...r, error: errorText(err) });
        }
      }

      return ok({ ticketId, noteId, posted: true, sent, failed, skipped: skippedReport }, sent.length === 0);
    },
  );
}
