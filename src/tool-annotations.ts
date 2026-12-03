/**
 * MCP tool annotations (spec 2025-06-18) for every tool, from one table.
 *
 * Each tool has a class and a human-readable title:
 *   read      readOnlyHint: true,  idempotentHint: true
 *   additive  readOnlyHint: false, destructiveHint: false  (create, add, upload)
 *   modify    readOnlyHint: false, destructiveHint: true   (update, close, delete)
 *
 * A `dryRun` option does not make a write tool read-only: the tool can still write.
 * `openWorldHint` is deliberately not set.
 *
 * `withToolAnnotations` wraps `server.tool` / `server.registerTool` and, right
 * after a tool registers, merges these values onto it. Annotations a tool sets
 * itself win. Apply it BEFORE `withGuard` / `withPii` so it is the outermost
 * wrapper and receives the registered-tool handle they pass back. It does not
 * touch the arguments, so the other wrappers see registrations unchanged.
 *
 * A tool missing from the table gets the cautious default (modify) and a title
 * made from its name, and the test in `__tests__/tool-annotations.test.ts`
 * fails, so a new tool must be classified on purpose.
 *
 * This module is side-effect free.
 */

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

export type AnnotationClass = "read" | "additive" | "modify";

export interface ToolAnnotationSet {
  title: string;
  readOnlyHint: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
}

// [tool name, class, title]
const TABLE: ReadonlyArray<readonly [string, AnnotationClass, string]> = [
  // Read-only
  ["cw_get_activity", "read", "Get activity"],
  ["cw_get_adjustment", "read", "Get inventory adjustment"],
  ["cw_get_agreement", "read", "Get agreement"],
  ["cw_get_agreement_additions", "read", "Get agreement additions"],
  ["cw_get_agreement_recap", "read", "Get agreement recap"],
  ["cw_get_catalog_item", "read", "Get catalog item"],
  ["cw_get_company", "read", "Get company"],
  ["cw_get_configuration", "read", "Get configuration"],
  ["cw_get_contact", "read", "Get contact"],
  ["cw_get_inventory_on_hand", "read", "Get inventory on hand"],
  ["cw_get_invoice", "read", "Get invoice"],
  ["cw_get_member", "read", "Get member"],
  ["cw_get_opportunity", "read", "Get opportunity"],
  ["cw_get_procurement_product", "read", "Get procurement product"],
  ["cw_get_project", "read", "Get project"],
  ["cw_get_project_ticket", "read", "Get project ticket"],
  ["cw_get_project_ticket_configurations", "read", "Get project ticket configurations"],
  ["cw_get_project_ticket_configurations_count", "read", "Count project ticket configurations"],
  ["cw_get_project_ticket_count", "read", "Count project tickets"],
  ["cw_get_project_ticket_documents", "read", "Get project ticket documents"],
  ["cw_get_project_ticket_documents_count", "read", "Count project ticket documents"],
  ["cw_get_project_ticket_notes", "read", "Get project ticket notes"],
  ["cw_get_project_ticket_notes_count", "read", "Count project ticket notes"],
  ["cw_get_purchase_order", "read", "Get purchase order"],
  ["cw_get_purchase_order_items", "read", "Get purchase order items"],
  ["cw_get_sales_order", "read", "Get sales order"],
  ["cw_get_sales_order_products", "read", "Get sales order products"],
  ["cw_get_ticket", "read", "Get ticket"],
  ["cw_get_ticket_configurations", "read", "Get ticket configurations"],
  ["cw_get_ticket_configurations_count", "read", "Count ticket configurations"],
  ["cw_get_ticket_count", "read", "Count tickets"],
  ["cw_get_ticket_documents", "read", "Get ticket documents"],
  ["cw_get_ticket_documents_count", "read", "Count ticket documents"],
  ["cw_get_ticket_notes", "read", "Get ticket notes"],
  ["cw_get_ticket_notes_count", "read", "Count ticket notes"],
  ["cw_get_time_entry", "read", "Get time entry"],
  ["cw_list_adjustment_types", "read", "List adjustment types"],
  ["cw_list_boards", "read", "List service boards"],
  ["cw_list_catalog_categories", "read", "List catalog categories"],
  ["cw_list_catalog_subcategories", "read", "List catalog subcategories"],
  ["cw_list_communication_types", "read", "List communication types"],
  ["cw_list_manufacturers", "read", "List manufacturers"],
  ["cw_list_priorities", "read", "List priorities"],
  ["cw_list_schedule_statuses", "read", "List schedule statuses"],
  ["cw_list_schedule_types", "read", "List schedule types"],
  ["cw_list_statuses", "read", "List board statuses"],
  ["cw_list_warehouse_bins", "read", "List warehouse bins"],
  ["cw_list_warehouses", "read", "List warehouses"],
  ["cw_search_activities", "read", "Search activities"],
  ["cw_search_agreement_recaps", "read", "Search agreement recaps"],
  ["cw_search_agreements", "read", "Search agreements"],
  ["cw_search_catalog_items", "read", "Search catalog items"],
  ["cw_search_companies", "read", "Search companies"],
  ["cw_search_configurations", "read", "Search configurations"],
  ["cw_search_contacts", "read", "Search contacts"],
  ["cw_search_invoices", "read", "Search invoices"],
  ["cw_search_members", "read", "Search members"],
  ["cw_search_opportunities", "read", "Search opportunities"],
  ["cw_search_opportunity_forecasts", "read", "Search opportunity forecasts"],
  ["cw_search_opportunity_notes", "read", "Search opportunity notes"],
  ["cw_search_procurement_products", "read", "Search procurement products"],
  ["cw_search_project_tickets", "read", "Search project tickets"],
  ["cw_search_projects", "read", "Search projects"],
  ["cw_search_purchase_orders", "read", "Search purchase orders"],
  ["cw_search_sales_orders", "read", "Search sales orders"],
  ["cw_search_sales_stages", "read", "Search sales stages"],
  ["cw_search_schedule_entries", "read", "Search schedule entries"],
  ["cw_search_tickets", "read", "Search tickets"],
  ["cw_search_time_entries", "read", "Search time entries"],
  ["cw_test_connection", "read", "Test ConnectWise connection"],

  // Additive writes
  ["cw_add_adjustment_detail", "additive", "Add inventory adjustment detail"],
  ["cw_add_project_ticket_note", "additive", "Add project ticket note"],
  ["cw_add_ticket_note", "additive", "Add ticket note"],
  ["cw_create_activity", "additive", "Create activity"],
  ["cw_create_adjustment", "additive", "Create inventory adjustment"],
  ["cw_create_agreement_addition", "additive", "Create agreement addition"],
  ["cw_create_catalog_item", "additive", "Create catalog item"],
  ["cw_create_company", "additive", "Create company"],
  ["cw_create_contact", "additive", "Create contact"],
  ["cw_create_opportunity", "additive", "Create opportunity"],
  ["cw_create_project", "additive", "Create project"],
  ["cw_create_project_ticket", "additive", "Create project ticket"],
  ["cw_create_schedule_entry", "additive", "Create schedule entry"],
  ["cw_create_ticket", "additive", "Create ticket"],
  ["cw_create_time_entry", "additive", "Create time entry"],
  ["cw_upload_document", "additive", "Upload document"],

  // Overwriting or removing writes
  ["cw_close_adjustment", "modify", "Close inventory adjustment"],
  ["cw_delete_time_entry", "modify", "Delete time entry"],
  ["cw_update_activity", "modify", "Update activity"],
  ["cw_update_agreement_addition", "modify", "Update agreement addition"],
  ["cw_update_catalog_item", "modify", "Update catalog item"],
  ["cw_update_company", "modify", "Update company"],
  ["cw_update_contact", "modify", "Update contact"],
  ["cw_update_contact_types", "modify", "Update contact types"],
  ["cw_update_invoice", "modify", "Update invoice"],
  ["cw_update_opportunity", "modify", "Update opportunity"],
  ["cw_update_project", "modify", "Update project"],
  ["cw_update_project_ticket", "modify", "Update project ticket"],
  ["cw_update_project_ticket_configurations", "modify", "Update project ticket configurations"],
  ["cw_update_schedule_entry", "modify", "Update schedule entry"],
  ["cw_update_ticket", "modify", "Update ticket"],
  ["cw_update_ticket_configurations", "modify", "Update ticket configurations"],
  ["cw_update_time_entry", "modify", "Update time entry"],
];

export const TOOL_CLASSES: ReadonlyMap<string, { class: AnnotationClass; title: string }> = new Map(
  TABLE.map(([name, cls, title]) => [name, { class: cls, title }]),
);

function titleFromName(name: string): string {
  const words = name.replace(/^cw_/, "").split("_").join(" ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** Annotations for a tool. An unknown tool is treated as a modifying write. */
export function annotationsFor(name: string): ToolAnnotationSet {
  const entry = TOOL_CLASSES.get(name);
  const title = entry?.title ?? titleFromName(name);
  switch (entry?.class) {
    case "read":
      return { title, readOnlyHint: true, idempotentHint: true };
    case "additive":
      return { title, readOnlyHint: false, destructiveHint: false };
    default:
      return { title, readOnlyHint: false, destructiveHint: true };
  }
}

interface RegisteredToolLike {
  update?: (updates: Record<string, unknown>) => void;
  annotations?: Record<string, unknown>;
  title?: string;
}

function apply(name: string, registered: unknown): void {
  const tool = registered as RegisteredToolLike | undefined;
  if (!tool || typeof tool.update !== "function") return;
  const base = annotationsFor(name);
  // Annotations the tool set itself win over the table.
  const annotations = { ...base, ...(tool.annotations ?? {}) };
  tool.update({ title: tool.title ?? base.title, annotations });
}

/** Call before withGuard / withPii and before any tool is registered. */
export function withToolAnnotations(server: McpServer): void {
  const originalTool = server.tool.bind(server) as unknown as (...a: unknown[]) => unknown;
  const originalRegister = server.registerTool.bind(server) as unknown as (...a: unknown[]) => unknown;

  (server as unknown as { tool: unknown }).tool = (...args: unknown[]) => {
    const registered = originalTool(...args);
    apply(args[0] as string, registered);
    return registered;
  };
  (server as unknown as { registerTool: unknown }).registerTool = (...args: unknown[]) => {
    const registered = originalRegister(...args);
    apply(args[0] as string, registered);
    return registered;
  };
}
