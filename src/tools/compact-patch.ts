/**
 * Compact result for JSON Patch update tools.
 *
 * Purpose: PATCH on a ticket returns the whole ticket (several KB). A caller that only
 * changed one field does not need it, and each copy costs tool-result budget. This
 * keeps only the top-level fields the patch touched, with `_info` links removed.
 *
 * Parameters: the record id, ConnectWise's PATCH response, the operations that were sent.
 *
 * Required permissions: none (pure function, no I/O).
 *
 * How to test: npx vitest run src/__tests__/compact-patch.test.ts
 *
 * Rollback: call sites return the raw response again; delete this file and revert them.
 */

function isRecord(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

/** Removes `_info` (self links, dates of last update) at every depth. */
export function stripInfo(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripInfo);
  if (isRecord(value)) {
    const out: Record<string, unknown> = {};
    for (const [key, inner] of Object.entries(value)) {
      if (key === "_info") continue;
      out[key] = stripInfo(inner);
    }
    return out;
  }
  return value;
}

/** First path segment, with any leading "/" removed: "status/id" -> "status". */
export function topLevelField(path: string): string {
  return path.replace(/^\/+/, "").split("/")[0] ?? "";
}

/**
 * Returns `{ id, updated }`, where `updated` holds the value each patched top-level
 * field has now. A field that is absent from the response (for example after a
 * `remove`) shows as null. A response with no body (204) returns a note instead.
 */
export function compactPatchResult(
  id: number,
  result: unknown,
  operations: ReadonlyArray<{ path: string }>,
): Record<string, unknown> {
  if (!isRecord(result)) {
    return { id, updated: null, note: "ConnectWise returned no record body. Use the get tool to read the result." };
  }
  const updated: Record<string, unknown> = {};
  for (const op of operations) {
    const field = topLevelField(op.path);
    if (!field || field in updated) continue;
    updated[field] = field in result ? stripInfo(result[field]) : null;
  }
  return { id: typeof result.id === "number" ? result.id : id, updated };
}
