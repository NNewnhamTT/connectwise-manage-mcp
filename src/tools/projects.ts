import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { CwManageClient, hasApiStatus } from "../api-client.js";
import { buildTicketNoteBody, mapCreatedNoteResponse } from "./note-payload.js";
import { fieldsSchema } from "./fields-param.js";
import { compactPatchResult } from "./compact-patch.js";

export function registerProjectTools(server: McpServer, client: CwManageClient) {
  server.tool(
    "cw_search_projects",
    "Search projects in ConnectWise Manage.",
    {
      conditions: z.string().optional().describe("ConnectWise conditions query string"),
      page: z.number().optional().describe("Page number (default: 1)"),
      pageSize: z.number().optional().describe("Results per page (default: 25, max: 1000)"),
      orderBy: z.string().optional().describe("Field to order by"),
      fields: fieldsSchema,
    },
    async ({ conditions, page, pageSize, orderBy, fields }) => {
      const result = await client.get("/project/projects", {
        conditions,
        page: page ?? 1,
        pageSize: pageSize ?? 25,
        orderBy,
        fields,
      });
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    },
  );

  server.tool(
    "cw_get_project",
    "Get a specific project by ID.",
    {
      id: z.number().describe("Project ID"),
    },
    async ({ id }) => {
      const result = await client.get(`/project/projects/${id}`);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    },
  );

  server.tool(
    "cw_search_project_tickets",
    "Search tickets under a project. Use projectId to filter by project, or conditions for CW query syntax.",
    {
      projectId: z.number().optional().describe("Filter by project ID"),
      conditions: z.string().optional().describe("ConnectWise conditions query string"),
      page: z.number().optional().describe("Page number (default: 1)"),
      pageSize: z.number().optional().describe("Results per page (default: 25, max: 1000)"),
      orderBy: z.string().optional().describe("Field to order by (e.g. 'id desc')"),
      fields: fieldsSchema,
    },
    async ({ projectId, conditions, page, pageSize, orderBy, fields }) => {
      const conditionParts: string[] = [];
      if (projectId !== undefined) conditionParts.push(`project/id=${projectId}`);
      if (conditions) conditionParts.push(conditions);

      const result = await client.get("/project/tickets", {
        conditions: conditionParts.join(" and ") || undefined,
        page: page ?? 1,
        pageSize: pageSize ?? 25,
        orderBy,
        fields,
      });
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    },
  );

  server.tool(
    "cw_get_project_ticket",
    "Get a specific project ticket by ID.",
    {
      id: z.number().describe("Project ticket ID"),
    },
    async ({ id }) => {
      const result = await client.get(`/project/tickets/${id}`);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    },
  );

  server.tool(
    "cw_get_project_ticket_notes",
    "Get all notes on a project ticket, including notes from any child tickets. If results are too large, retry with `fields` and a smaller `pageSize`. Use `conditions` to filter and `orderBy` to sort.",
    {
      id: z.number().describe("Project ticket ID"),
      page: z.number().optional().describe("Page number (default: 1)"),
      pageSize: z.number().optional().describe("Results per page (default: 25, max: 1000)"),
      conditions: z.string().optional().describe("Optional. ConnectWise conditions query string on note fields."),
      orderBy: z.string().optional().describe("Optional. Field to order by (e.g. 'id desc')"),
      fields: fieldsSchema,
    },
    async ({ id, page, pageSize, conditions, orderBy, fields }) => {
      const params = {
        page: page ?? 1,
        pageSize: pageSize ?? 25,
        conditions,
        orderBy,
        fields,
      };
      try {
        const result = await client.get(`/project/tickets/${id}/allNotes`, params);
        return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
      } catch (err: unknown) {
        if (hasApiStatus(err, 404, 405)) {
          // allNotes not supported on this CWM version — fall back to /notes
          const result = await client.get(`/project/tickets/${id}/notes`, params);
          return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
        }
        throw err;
      }
    },
  );

  server.tool(
    "cw_add_project_ticket_note",
    "Add a note to a project ticket. Use internalAnalysisFlag for internal-only notes or resolutionFlag for resolution notes. Defaults to a plain discussion note. emailContactFlag, emailResourceFlag, and emailCcFlag are not note fields, are not sent, and never default to true. memberId is sent as member.id only when set.",
    {
      id: z.number().describe("Project ticket ID"),
      text: z.string().describe("Note text content"),
      detailDescriptionFlag: z.boolean().optional().describe("Add as detail description (default: unset)"),
      internalAnalysisFlag: z.boolean().optional().describe("Mark as internal analysis only (default: unset)"),
      resolutionFlag: z.boolean().optional().describe("Mark as resolution note (default: unset)"),
      memberId: z
        .number()
        .int()
        .positive()
        .optional()
        .describe("Author member id, sent as member { id } only when set. Omit and Manage attributes the note to the API member."),
    },
    async ({ id, text, detailDescriptionFlag, internalAnalysisFlag, resolutionFlag, memberId }) => {
      const body = buildTicketNoteBody({
        text,
        detailDescriptionFlag,
        internalAnalysisFlag,
        resolutionFlag,
        memberId,
      });

      try {
        const result = await client.post<Record<string, unknown>>(`/project/tickets/${id}/notes`, body);
        const mapped = mapCreatedNoteResponse(result, {
          detailDescriptionFlag,
          internalAnalysisFlag,
          resolutionFlag,
        });
        return { content: [{ type: "text" as const, text: JSON.stringify(mapped, null, 2) }] };
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        return { content: [{ type: "text" as const, text: msg }], isError: true as const };
      }
    },
  );

  server.tool(
    "cw_create_project",
    "Create a new project.",
    {
      name: z.string().describe("Project name"),
      boardId: z.number().describe("Project board ID"),
      companyId: z.number().describe("Company ID"),
      estimatedStart: z.string().optional().describe("Estimated start date (ISO 8601)"),
      estimatedEnd: z.string().optional().describe("Estimated end date (ISO 8601)"),
      description: z.string().optional().describe("Project description"),
      managerId: z.number().optional().describe("Project manager member ID"),
    },
    async ({ name, boardId, companyId, estimatedStart, estimatedEnd, description, managerId }) => {
      const body: Record<string, unknown> = {
        name,
        board: { id: boardId },
        company: { id: companyId },
      };
      if (estimatedStart) body.estimatedStart = estimatedStart;
      if (estimatedEnd) body.estimatedEnd = estimatedEnd;
      if (description) body.description = description;
      if (managerId) body.manager = { id: managerId };

      const result = await client.post("/project/projects", body);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    },
  );

  // ---------------------------------------------------------------------------
  // Added 2026-12-02 to mirror the service ticket tools for project tickets.
  // UNVERIFIED: none of the endpoints below have been called against a live
  // ConnectWise Manage instance. Each was written by analogy with the service
  // ticket tools and the /project/* routes already used above. Test on one
  // named test project/ticket before relying on them.
  // ---------------------------------------------------------------------------

  // Named cw_update_project so it is classified as a write tool (src/guard/policy.ts).
  server.tool(
    "cw_update_project",
    "Update an existing project using JSON Patch operations (PATCH /project/projects/{id}). UNVERIFIED against a live instance.",
    {
      id: z.number().int().positive().describe("Project ID"),
      operations: z
        .array(
          z.object({
            op: z.enum(["replace", "add", "remove"]).describe("Patch operation"),
            path: z.string().describe("JSON path (e.g. 'name', 'status/id', 'manager/id')"),
            value: z.unknown().optional().describe("New value"),
          }),
        )
        .min(1)
        .describe("Array of JSON Patch operations"),
    },
    async ({ id, operations }) => {
      const result = await client.patch(`/project/projects/${id}`, operations);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    },
  );

  // Named cw_get_* on purpose (read-level by prefix, see src/guard/policy.ts).
  server.tool(
    "cw_get_project_ticket_count",
    "Count project tickets that match a ConnectWise conditions query, without returning them. Returns {\"count\": N}. Use projectId to count one project's tickets. UNVERIFIED against a live instance.",
    {
      projectId: z.number().int().positive().optional().describe("Filter by project ID"),
      conditions: z.string().optional().describe("ConnectWise conditions query string"),
    },
    async ({ projectId, conditions }) => {
      const parts: string[] = [];
      if (projectId !== undefined) parts.push(`project/id=${projectId}`);
      if (conditions) parts.push(conditions);
      const result = await client.get("/project/tickets/count", {
        conditions: parts.join(" and ") || undefined,
      });
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    },
  );

  server.tool(
    "cw_create_project_ticket",
    "Create a new project ticket (POST /project/tickets). projectId is required. phaseId is optional here; whether Manage requires it is UNVERIFIED. Field names such as initialDescription are copied from the service ticket tool and are UNVERIFIED for project tickets.",
    {
      summary: z.string().describe("Ticket summary/title"),
      projectId: z.number().int().positive().describe("Project ID the ticket belongs to"),
      phaseId: z.number().int().positive().optional().describe("Project phase ID"),
      boardId: z.number().optional().describe("Board ID"),
      statusId: z.number().optional().describe("Status ID"),
      priorityId: z.number().optional().describe("Priority ID"),
      typeId: z.number().optional().describe("Type ID"),
      subTypeId: z.number().optional().describe("SubType ID"),
      itemId: z.number().optional().describe("Item ID. Omit to leave it unset."),
      contactId: z.number().optional().describe("Contact ID to associate"),
      initialDescription: z.string().optional().describe("Initial ticket description"),
    },
    async ({ summary, projectId, phaseId, boardId, statusId, priorityId, typeId, subTypeId, itemId, contactId, initialDescription }) => {
      const body: Record<string, unknown> = { summary, project: { id: projectId } };
      if (phaseId) body.phase = { id: phaseId };
      if (boardId) body.board = { id: boardId };
      if (statusId) body.status = { id: statusId };
      if (priorityId) body.priority = { id: priorityId };
      if (typeId) body.type = { id: typeId };
      if (subTypeId) body.subType = { id: subTypeId };
      if (itemId) body.item = { id: itemId };
      if (contactId) body.contact = { id: contactId };
      if (initialDescription) body.initialDescription = initialDescription;

      const result = await client.post("/project/tickets", body);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    },
  );

  server.tool(
    "cw_update_project_ticket",
    "Update an existing project ticket using JSON Patch operations (PATCH /project/tickets/{id}). Returns only the fields you patched ({ id, updated }), not the whole ticket. UNVERIFIED against a live instance.",
    {
      id: z.number().int().positive().describe("Project ticket ID"),
      operations: z
        .array(
          z.object({
            op: z.enum(["replace", "add", "remove"]).describe("Patch operation"),
            path: z.string().describe("JSON path (e.g. 'status/id', 'summary')"),
            value: z.unknown().optional().describe("New value"),
          }),
        )
        .min(1)
        .describe("Array of JSON Patch operations"),
    },
    async ({ id, operations }) => {
      const result = await client.patch(`/project/tickets/${id}`, operations);
      return { content: [{ type: "text", text: JSON.stringify(compactPatchResult(id, result, operations), null, 2) }] };
    },
  );

  // Named cw_get_* on purpose (read-level by prefix, see src/guard/policy.ts).
  server.tool(
    "cw_get_project_ticket_notes_count",
    "Count the notes on a project ticket without returning them. Returns {\"count\": N}. Calls /project/tickets/{id}/allNotes/count with no fallback. UNVERIFIED against a live instance.",
    {
      id: z.number().int().positive().describe("Project ticket ID"),
      conditions: z.string().optional().describe("Optional. ConnectWise conditions query string on note fields."),
    },
    async ({ id, conditions }) => {
      // No /notes/count fallback, same decision as cw_get_ticket_notes_count
      // (see Changes/2026-10-27_ALL_cw-mcp-count-tools.md): a 404 shows as an error.
      const result = await client.get(`/project/tickets/${id}/allNotes/count`, { conditions });
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    },
  );

  // Named cw_get_* on purpose. Metadata only. File content is never downloaded.
  // UNVERIFIED: queries /system/documents filtered by recordType 'ProjectTicket'.
  // Whether Manage accepts that record type and filter is not confirmed.
  server.tool(
    "cw_get_project_ticket_documents",
    "List the documents (attachments) on a project ticket: metadata only, no file content. Queries GET /system/documents with conditions recordType='ProjectTicket' and the ticket ID. UNVERIFIED against a live instance.",
    {
      id: z.number().int().positive().describe("Project ticket ID"),
      page: z.number().optional().describe("Page number (default: 1)"),
      pageSize: z.number().optional().describe("Results per page (default: 25, max: 1000)"),
      conditions: z.string().optional().describe("Optional. Extra ConnectWise conditions on document fields."),
      orderBy: z.string().optional().describe("Optional. Field to order by (e.g. 'id desc')"),
      fields: fieldsSchema,
    },
    async ({ id, page, pageSize, conditions, orderBy, fields }) => {
      const parts = [`recordType='ProjectTicket'`, `recordId=${id}`];
      if (conditions) parts.push(conditions);
      const result = await client.get("/system/documents", {
        conditions: parts.join(" and "),
        page: page ?? 1,
        pageSize: pageSize ?? 25,
        orderBy,
        fields,
      });
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    },
  );

  // Named cw_get_* on purpose (read-level by prefix, see src/guard/policy.ts).
  server.tool(
    "cw_get_project_ticket_documents_count",
    "Count the documents on a project ticket without listing them. Returns {\"count\": N}. UNVERIFIED against a live instance (same /system/documents filter as cw_get_project_ticket_documents).",
    {
      id: z.number().int().positive().describe("Project ticket ID"),
      conditions: z.string().optional().describe("Optional. Extra ConnectWise conditions on document fields."),
    },
    async ({ id, conditions }) => {
      const parts = [`recordType='ProjectTicket'`, `recordId=${id}`];
      if (conditions) parts.push(conditions);
      const result = await client.get("/system/documents/count", { conditions: parts.join(" and ") });
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    },
  );

  server.tool(
    "cw_get_project_ticket_configurations",
    "Get configuration references associated with a project ticket, one page at a time (default: page 1, 25 results). Use cw_get_configuration for full details. UNVERIFIED: GET /project/tickets/{id}/configurations not confirmed against a live instance.",
    {
      id: z.number().int().positive().describe("Project ticket ID"),
      page: z.number().int().positive().optional().describe("Page number (default: 1)"),
      pageSize: z.number().int().positive().max(1000).optional().describe("Results per page (default: 25, max: 1000)"),
      conditions: z.string().optional().describe("ConnectWise conditions query string"),
      orderBy: z.string().optional().describe("Field to order by (e.g. 'id asc')"),
    },
    async ({ id, page, pageSize, conditions, orderBy }) => {
      const result = await client.get(`/project/tickets/${id}/configurations`, {
        page: page ?? 1,
        pageSize: pageSize ?? 25,
        conditions,
        orderBy,
      });
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    },
  );

  // Named cw_get_* on purpose (read-level by prefix, see src/guard/policy.ts).
  server.tool(
    "cw_get_project_ticket_configurations_count",
    "Count the configurations associated with a project ticket without listing them. Returns {\"count\": N}. UNVERIFIED against a live instance.",
    {
      id: z.number().int().positive().describe("Project ticket ID"),
      conditions: z.string().optional().describe("Optional. ConnectWise conditions query string."),
    },
    async ({ id, conditions }) => {
      const result = await client.get(`/project/tickets/${id}/configurations/count`, { conditions });
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    },
  );

  server.tool(
    "cw_update_project_ticket_configurations",
    "Add or remove configuration associations on a project ticket. Operations run sequentially in the supplied order. Removing an association leaves the configuration object intact. Continues after individual failures without rollback; returns every operation's outcome and sets isError if any fail. UNVERIFIED: POST/DELETE /project/tickets/{id}/configurations not confirmed against a live instance.",
    {
      id: z.number().int().positive().describe("Project ticket ID"),
      operations: z
        .array(
          z.object({
            action: z.enum(["add", "remove"]).describe("Add or remove the ticket association"),
            configurationId: z.number().int().positive().describe("Existing configuration object ID"),
          }),
        )
        .min(1)
        .describe("Nonempty ordered list of configuration association changes"),
    },
    async ({ id, operations }) => {
      const results = [];
      const path = `/project/tickets/${id}/configurations`;
      for (const operation of operations) {
        try {
          if (operation.action === "add") {
            const configuration = await client.post(path, { id: operation.configurationId });
            results.push({ ...operation, success: true, configuration });
          } else {
            await client.delete(`${path}/${operation.configurationId}`);
            results.push({ ...operation, success: true });
          }
        } catch (err: unknown) {
          results.push({
            ...operation,
            success: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }
      const success = results.every((r) => r.success);
      return {
        content: [{ type: "text", text: JSON.stringify({ projectTicketId: id, success, results }, null, 2) }],
        isError: !success,
      };
    },
  );
}
