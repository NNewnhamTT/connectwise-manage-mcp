import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { CwManageClient } from "../api-client.js";
import { fieldsSchema } from "./fields-param.js";

export function registerServiceTools(server: McpServer, client: CwManageClient) {
  server.tool(
    "cw_list_boards",
    "List service boards in ConnectWise Manage. Each board is a large object (about 3 KB), so a full list can be too big to read. Retry with `fields` (e.g. 'id,name,inactiveFlag,projectFlag') and 'conditions' (e.g. 'inactiveFlag=false') to get a short list.",
    {
      conditions: z.string().optional().describe("ConnectWise conditions query string"),
      page: z.number().optional().describe("Page number (default: 1)"),
      pageSize: z.number().optional().describe("Results per page (default: 25, max: 1000)"),
      fields: fieldsSchema,
    },
    async ({ conditions, page, pageSize, fields }) => {
      const result = await client.get("/service/boards", {
        conditions,
        page: page ?? 1,
        pageSize: pageSize ?? 25,
        fields,
      });
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    },
  );

  server.tool(
    "cw_list_priorities",
    "List ticket priorities in ConnectWise Manage.",
    {
      conditions: z.string().optional().describe("ConnectWise conditions query string"),
      page: z.number().optional().describe("Page number (default: 1)"),
      pageSize: z.number().optional().describe("Results per page (default: 25, max: 1000)"),
      fields: fieldsSchema,
    },
    async ({ conditions, page, pageSize, fields }) => {
      const result = await client.get("/service/priorities", {
        conditions,
        page: page ?? 1,
        pageSize: pageSize ?? 25,
        fields,
      });
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    },
  );

  server.tool(
    "cw_list_statuses",
    "List ticket statuses for a specific service board in ConnectWise Manage. Each status is about 1 KB. Retry with `fields` (e.g. 'id,name,inactive,closedStatus,defaultFlag,emailTemplate/id,emailTemplate/identifier') to get a short list. A status with an emailTemplate sends that email when a ticket moves to it.",
    {
      boardId: z.number().describe("Service board ID"),
      conditions: z.string().optional().describe("ConnectWise conditions query string"),
      page: z.number().optional().describe("Page number (default: 1)"),
      pageSize: z.number().optional().describe("Results per page (default: 25, max: 1000)"),
      fields: fieldsSchema,
    },
    async ({ boardId, conditions, page, pageSize, fields }) => {
      const result = await client.get(`/service/boards/${boardId}/statuses`, {
        conditions,
        page: page ?? 1,
        pageSize: pageSize ?? 25,
        fields,
      });
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    },
  );

  // Board lookups: the ids that cw_categorize_ticket, cw_create_ticket (typeId,
  // subTypeId, itemId) and cw_update_ticket need. Named cw_list_* so the guard
  // classifies them as read (src/guard/policy.ts).
  // ASSUMPTION (UNVERIFIED live, 2026-12-22): /service/boards/{id}/types, /subtypes and
  // /items exist and return id, name and inactiveFlag.
  const lookups = [
    {
      tool: "cw_list_board_types",
      segment: "types",
      what: "ticket types",
      note: "Types are the first level of a board's ticket categories.",
    },
    {
      tool: "cw_list_board_subtypes",
      segment: "subtypes",
      what: "ticket subTypes",
      note: "SubTypes are the second level. Pass `fields` to see more properties.",
    },
    {
      tool: "cw_list_board_items",
      segment: "items",
      what: "ticket items",
      note: "Items are the third level, for example to find the id of the item named 'Default'. Use conditions \"name='Default'\".",
    },
  ] as const;

  for (const { tool, segment, what, note } of lookups) {
    server.tool(
      tool,
      `List the ${what} defined on a service board (GET /service/boards/{boardId}/${segment}). Returns id, name and inactiveFlag by default, so the list stays short. ${note} Use an id here as typeId, subTypeId or itemId on cw_create_ticket, or pass a name or id to cw_categorize_ticket. Use 'conditions' such as "inactiveFlag=false" to hide inactive rows.`,
      {
        boardId: z.number().int().positive().describe("Service board ID (see cw_list_boards, or board/id on a ticket)"),
        conditions: z.string().optional().describe("ConnectWise conditions query string, e.g. \"inactiveFlag=false\" or \"name='Default'\""),
        page: z.number().optional().describe("Page number (default: 1)"),
        pageSize: z.number().optional().describe("Results per page (default: 100, max: 1000)"),
        fields: z
          .string()
          .optional()
          .describe("Optional. Comma-separated CW fields to return. Default: 'id,name,inactiveFlag'."),
      },
      async ({ boardId, conditions, page, pageSize, fields }) => {
        const result = await client.get(`/service/boards/${boardId}/${segment}`, {
          conditions,
          page: page ?? 1,
          pageSize: pageSize ?? 100,
          fields: fields ?? "id,name,inactiveFlag",
        });
        return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
      },
    );
  }
}
