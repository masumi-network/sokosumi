import type { ApiResponse } from "./api-response.js";

export function asRecord(input: unknown): Record<string, unknown> {
  return input && typeof input === "object" && !Array.isArray(input)
    ? (input as Record<string, unknown>)
    : {};
}

export function requireId(id: string, name: string): void {
  if (!id) throw new Error(`${name} is required`);
}

export function listResponse(
  parsed: ApiResponse<unknown>,
): ApiResponse<unknown[]> {
  return { ...parsed, data: Array.isArray(parsed.data) ? parsed.data : [] };
}

/** `meta.pagination.nextCursor` of a Core list page, or null on the last page. */
export function nextCursor(response: ApiResponse<unknown[]>): string | null {
  const pagination = response.meta?.pagination;
  if (!pagination || typeof pagination !== "object") return null;
  const next = (pagination as Record<string, unknown>).nextCursor;
  return typeof next === "string" && next ? next : null;
}

export function nullableString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

export function nullableNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}
