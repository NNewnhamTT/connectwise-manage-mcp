import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { CwManageClient } from "../api-client.js";

/**
 * Procurement inventory tools (ConnectWise Procurement API).
 *
 * Read-only. Covers the warehouse structure (warehouses and their bins), the
 * on-hand stock held in each bin, and reading Inventory Adjustments. The
 * adjustment write tools (create, add detail, close) were removed on purpose:
 * closing an adjustment posts stock and ledger entries and is not reversible.
 *
 * Field names below are taken from the ConnectWise Manage OpenAPI spec
 * (ProcurementAdjustment, AdjustmentDetail, AdjustmentType, Warehouse,
 * WarehouseBin and InventoryOnHand). Two gaps in that spec are worth knowing:
 *
 * 1. ProcurementAdjustment has no "summary" field. The free-text fields are
 *    reason (max 100 characters) and notes (unbounded).
 * 2. Nothing in the spec exposes an average cost. InventoryOnHand carries only
 *    catalogItem, warehouse, warehouseBin, onHand and serialNumbers. The unit
 *    cost reported by cw_get_inventory_on_hand is therefore the catalog item's
 *    own cost field, which is the standing cost rather than the weighted
 *    average cost that ConnectWise itself holds against the inventory.
 */

/** ConnectWise caps pageSize at 1000 on every paged endpoint. */
const MAX_PAGE_SIZE = 1000;

/**
 * Bins are scanned concurrently, kept low so a wide scan does not trip API rate limits.
 * Concurrent requests are safe when TLS verification is relaxed: CwManageClient scopes
 * rejectUnauthorized to its own undici Agent and never writes NODE_TLS_REJECT_UNAUTHORIZED.
 */
const BIN_SCAN_CONCURRENCY = 4;

/** Catalog item lookups are chunked so the conditions string stays a sane length. */
const CATALOG_LOOKUP_CHUNK = 100;

interface Reference {
  id?: number | null;
  identifier?: string;
  name?: string;
}

interface WarehouseBinRecord {
  id?: number;
  name?: string;
  warehouse?: Reference;
  inactiveFlag?: boolean | null;
}

interface SerialNumberRecord {
  id?: number | null;
  serialNumber?: string;
}

interface InventoryOnHandRecord {
  id?: number;
  catalogItem?: Reference;
  warehouse?: Reference;
  warehouseBin?: Reference;
  onHand?: number | null;
  serialNumbers?: SerialNumberRecord[];
}

interface CatalogItemRecord {
  id?: number;
  identifier?: string;
  description?: string;
  cost?: number | null;
  serializedFlag?: boolean | null;
}

/**
 * Read every page of a ConnectWise collection endpoint.
 *
 * ConnectWise returns a bare array and no total count, so the only reliable
 * stop condition is a short page. maxPages guards against an endpoint that
 * ignores paging and hands back the same page forever. Hitting it throws
 * rather than returning a truncated list, because callers total the rows and
 * a silent partial result would give wrong totals.
 */
async function fetchAllPages<T>(
  client: CwManageClient,
  path: string,
  params: Record<string, string | number | undefined> = {},
  maxPages = 100,
): Promise<T[]> {
  const pageSize = MAX_PAGE_SIZE;
  const all: T[] = [];

  for (let page = 1; page <= maxPages; page++) {
    const batch = await client.get<T[]>(path, { ...params, page, pageSize });
    if (!Array.isArray(batch) || batch.length === 0) break;
    all.push(...batch);
    if (batch.length < pageSize) break;
    if (page === maxPages) {
      throw new Error(
        `Pagination limit of ${maxPages} pages reached before ${path} ended. Narrow the request rather than accept a partial result.`,
      );
    }
  }

  return all;
}

/** Run an async mapper over items, at most `limit` in flight at once. */
async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  mapper: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;

  const workers = Array.from(
    { length: Math.min(limit, items.length) },
    async () => {
      for (let index = cursor++; index < items.length; index = cursor++) {
        results[index] = await mapper(items[index]);
      }
    },
  );

  await Promise.all(workers);
  return results;
}

/** Combine a caller-supplied conditions string with a filter this tool adds itself. */
function andConditions(...parts: Array<string | undefined>): string | undefined {
  const kept = parts.filter((p): p is string => Boolean(p && p.trim()));
  if (kept.length === 0) return undefined;
  if (kept.length === 1) return kept[0];
  return kept.map((p) => `(${p})`).join(" and ");
}

/** Round to cents so accumulated floating point noise does not reach the caller. */
function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * Register the read-only procurement inventory tools (warehouses, bins,
 * on-hand scan, and inventory adjustment reads) on the MCP server.
 *
 * @param server MCP server to register tools on.
 * @param client ConnectWise Manage client used by the tools.
 */
export function registerProcurementTools(server: McpServer, client: CwManageClient) {
  // -------------------------------------------------------------------------
  // Warehouse structure
  // -------------------------------------------------------------------------

  server.tool(
    "cw_list_warehouses",
    "List inventory warehouses in ConnectWise Manage. A warehouse groups the bins that actually hold stock, so start here before reading on-hand quantities or building an adjustment. Each warehouse carries name, location, department, currency and the inactiveFlag / lockedFlag pair: a locked warehouse rejects adjustments.",
    {
      conditions: z
        .string()
        .optional()
        .describe(
          "ConnectWise conditions query string (e.g. \"inactiveFlag = false\" or \"name like '%Perth%'\")",
        ),
      page: z.number().optional().describe("Page number (default: 1)"),
      pageSize: z
        .number()
        .optional()
        .describe("Results per page (default: 25, max: 1000)"),
      orderBy: z.string().optional().describe("Field to order by (e.g. 'name asc')"),
    },
    async ({ conditions, page, pageSize, orderBy }) => {
      const result = await client.get("/procurement/warehouses", {
        conditions,
        page: page ?? 1,
        pageSize: pageSize ?? 25,
        orderBy,
      });
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    },
  );

  server.tool(
    "cw_list_warehouse_bins",
    "List warehouse bins in ConnectWise Manage. A bin is the location stock actually sits in, and every inventory adjustment line names one. Pass warehouseId to list only the bins of a single warehouse. The quantityOnHand on a bin is a rollup across every item in it, so use cw_get_inventory_on_hand for per-item stock.",
    {
      warehouseId: z
        .number()
        .optional()
        .describe("Only return bins belonging to this warehouse ID"),
      conditions: z
        .string()
        .optional()
        .describe(
          "ConnectWise conditions query string (e.g. \"inactiveFlag = false\"). Combined with warehouseId when both are given",
        ),
      page: z.number().optional().describe("Page number (default: 1)"),
      pageSize: z
        .number()
        .optional()
        .describe("Results per page (default: 25, max: 1000)"),
      orderBy: z.string().optional().describe("Field to order by (e.g. 'name asc')"),
    },
    async ({ warehouseId, conditions, page, pageSize, orderBy }) => {
      const result = await client.get("/procurement/warehouseBins", {
        conditions: andConditions(
          conditions,
          warehouseId !== undefined ? `warehouse/id = ${warehouseId}` : undefined,
        ),
        page: page ?? 1,
        pageSize: pageSize ?? 25,
        orderBy,
      });
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    },
  );

  // -------------------------------------------------------------------------
  // On-hand stock
  // -------------------------------------------------------------------------

  server.tool(
    "cw_get_inventory_on_hand",
    "Report every catalog item holding non-zero stock, one row per warehouse bin. Negative on-hand is reported too, because a negative balance is exactly what an adjustment usually has to correct. ConnectWise exposes on-hand only per bin, so this walks every bin and pages each one fully, which makes a whole-instance scan slow: pass warehouseId or binIds to narrow it. Each row gives the catalog item ID, identifier and description, the warehouse and bin, the on-hand quantity, the unit cost and the extended value, plus any serial numbers held in that bin. Read the cost with care: the ConnectWise API exposes no average cost field anywhere, so unitCost here is the catalog item's own cost field, which is the standing cost and not the weighted average cost ConnectWise values the stock at.",
    {
      warehouseId: z
        .number()
        .optional()
        .describe(
          "Only scan bins in this warehouse ID. Strongly recommended: scanning every bin in the instance can take a long time",
        ),
      binIds: z
        .array(z.number())
        .optional()
        .describe(
          "Only scan these specific warehouse bin IDs. Takes precedence over warehouseId",
        ),
      catalogItemId: z
        .number()
        .optional()
        .describe("Only report rows for this catalog item ID"),
      includeInactiveBins: z
        .boolean()
        .optional()
        .describe(
          "Include bins flagged inactive (default: false). An inactive bin can still hold stock",
        ),
      includeSerialNumbers: z
        .boolean()
        .optional()
        .describe(
          "Include the serial numbers held in each bin for serialised items (default: true)",
        ),
      includeCosts: z
        .boolean()
        .optional()
        .describe(
          "Look up catalog item cost and description to compute extended value (default: true). Set false to skip the extra catalog calls",
        ),
    },
    async ({
      warehouseId,
      binIds,
      catalogItemId,
      includeInactiveBins,
      includeSerialNumbers,
      includeCosts,
    }) => {
      const withSerials = includeSerialNumbers ?? true;
      const withCosts = includeCosts ?? true;

      // 1. Work out which bins to scan.
      const binConditions =
        binIds && binIds.length > 0
          ? `id in (${binIds.join(",")})`
          : andConditions(
              warehouseId !== undefined ? `warehouse/id = ${warehouseId}` : undefined,
              includeInactiveBins ? undefined : "inactiveFlag = false",
            );

      const bins = await fetchAllPages<WarehouseBinRecord>(
        client,
        "/procurement/warehouseBins",
        { conditions: binConditions },
      );

      const scannable = bins.filter((bin) => typeof bin.id === "number");

      // 2. Page every bin's on-hand list.
      const perBin = await mapWithConcurrency(
        scannable,
        BIN_SCAN_CONCURRENCY,
        async (bin) =>
          fetchAllPages<InventoryOnHandRecord>(
            client,
            `/procurement/warehouseBins/${bin.id}/inventoryOnHand`,
            catalogItemId !== undefined
              ? { conditions: `catalogItem/id = ${catalogItemId}` }
              : {},
          ),
      );

      // 3. Keep only non-zero balances, negatives included.
      const onHandRows = perBin
        .flat()
        .filter((row) => typeof row.onHand === "number" && row.onHand !== 0);

      // 4. Enrich with catalog cost and description. The InventoryOnHand
      //    catalogItem reference carries identifier and name but no cost, so
      //    the items are looked up in chunks.
      const catalogById = new Map<number, CatalogItemRecord>();
      if (withCosts) {
        const ids = [
          ...new Set(
            onHandRows
              .map((row) => row.catalogItem?.id)
              .filter((id): id is number => typeof id === "number"),
          ),
        ];

        for (let i = 0; i < ids.length; i += CATALOG_LOOKUP_CHUNK) {
          const chunk = ids.slice(i, i + CATALOG_LOOKUP_CHUNK);
          const items = await fetchAllPages<CatalogItemRecord>(
            client,
            "/procurement/catalog",
            { conditions: `id in (${chunk.join(",")})` },
          );
          for (const item of items) {
            if (typeof item.id === "number") catalogById.set(item.id, item);
          }
        }
      }

      const rows = onHandRows.map((row) => {
        const itemId = row.catalogItem?.id ?? null;
        const item = typeof itemId === "number" ? catalogById.get(itemId) : undefined;
        const onHand = row.onHand as number;
        const unitCost = item?.cost ?? null;
        const serials = (row.serialNumbers ?? [])
          .map((s) => s.serialNumber)
          .filter((s): s is string => Boolean(s));

        return {
          catalogItemId: itemId,
          identifier: row.catalogItem?.identifier ?? item?.identifier ?? null,
          description: item?.description ?? row.catalogItem?.name ?? null,
          warehouseId: row.warehouse?.id ?? null,
          warehouse: row.warehouse?.name ?? null,
          warehouseBinId: row.warehouseBin?.id ?? null,
          warehouseBin: row.warehouseBin?.name ?? null,
          onHand,
          unitCost,
          extendedValue:
            typeof unitCost === "number" ? round2(unitCost * onHand) : null,
          serialised: item?.serializedFlag ?? null,
          serialNumberCount: serials.length,
          ...(withSerials && serials.length > 0 ? { serialNumbers: serials } : {}),
        };
      });

      const valued = rows.filter((r) => typeof r.extendedValue === "number");
      const totalValue = round2(
        valued.reduce((sum, r) => sum + (r.extendedValue as number), 0),
      );

      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              {
                summary: {
                  binsScanned: scannable.length,
                  binsWithStock: new Set(rows.map((r) => r.warehouseBinId)).size,
                  rowCount: rows.length,
                  negativeRowCount: rows.filter((r) => r.onHand < 0).length,
                  distinctCatalogItems: new Set(rows.map((r) => r.catalogItemId)).size,
                  totalOnHandUnits: rows.reduce((sum, r) => sum + r.onHand, 0),
                  totalExtendedValue: totalValue,
                  rowsMissingCost: rows.length - valued.length,
                  valueBasis: withCosts
                    ? "Catalog item cost field, in the ConnectWise instance currency. The API exposes no average cost, so this is the standing cost and not the weighted average cost ConnectWise values the stock at."
                    : "Costs not requested, so no value was computed.",
                },
                rows,
              },
              null,
              2,
            ),
          },
        ],
      };
    },
  );

  // -------------------------------------------------------------------------
  // Adjustments
  // -------------------------------------------------------------------------

  server.tool(
    "cw_list_adjustment_types",
    "List inventory adjustment types in ConnectWise Manage. Every adjustment header names one. Each type carries an identifier, a name and an auditTrailFlag. The type is what tells ConnectWise which general ledger account the adjustment posts against, so pick it deliberately rather than taking the first row.",
    {
      conditions: z.string().optional().describe("ConnectWise conditions query string"),
      page: z.number().optional().describe("Page number (default: 1)"),
      pageSize: z
        .number()
        .optional()
        .describe("Results per page (default: 25, max: 1000)"),
      orderBy: z
        .string()
        .optional()
        .describe("Field to order by (e.g. 'identifier asc')"),
    },
    async ({ conditions, page, pageSize, orderBy }) => {
      const result = await client.get("/procurement/adjustments/types", {
        conditions,
        page: page ?? 1,
        pageSize: pageSize ?? 25,
        orderBy,
      });
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    },
  );

  server.tool(
    "cw_get_adjustment",
    "Get an inventory adjustment header together with every one of its detail lines. Use this to review an adjustment and to read back the unitCost ConnectWise applied to each line. The header's closedFlag tells you whether it has already posted.",
    {
      id: z.number().describe("Adjustment ID"),
    },
    async ({ id }) => {
      const adjustment = await client.get<Record<string, unknown>>(
        `/procurement/adjustments/${id}`,
      );
      const details = await fetchAllPages<Record<string, unknown>>(
        client,
        `/procurement/adjustments/${id}/details`,
      );

      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              {
                adjustment,
                detailCount: details.length,
                details,
              },
              null,
              2,
            ),
          },
        ],
      };
    },
  );
}
