import { normalizeResourceUrl } from "@/services/x402-job.resource";

/**
 * The paid resources an x402 agent lists in the spec the registry validated
 * and Core synced (`Agent.spec`). Soko Bot may only pay a resource listed here.
 *
 * Two formats arrive, named by `Agent.specFormat`:
 * - `X402Manifest` (Masumi): `resources[]` with an absolute `resource` URL.
 * - `X402Discovery` (plain x402 discovery JSON, as at `/.well-known/x402`): a
 *   list under `resources`, `endpoints` or `items`. An entry is a string
 *   (`https://...`, `/path` or `GET /path`) or an object naming its target by
 *   `resource`, `url` or `path`. A path resolves against the origin of the
 *   agent's discovery URL, never against a host the seller names elsewhere.
 *
 * All of it is seller-written text. Only https URLs survive, and the pay path
 * still checks each one against the agent's registered payment sources.
 */
export interface X402Resource {
  resource: string;
  method: X402ResourceMethod;
  description: string | null;
  inputSchema: Record<string, unknown> | null;
  /** The seller's own price claim, for display only; the 402 is the price. */
  priceHint: string | null;
}

export type X402ResourceMethod = "GET" | "POST";

const LIST_KEYS = ["resources", "endpoints", "items"] as const;
const TARGET_PATTERN = /^(?:([A-Z]+) )?(\S+)$/;

type JsonObject = Record<string, unknown>;

function isObject(value: unknown): value is JsonObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function entriesOf(spec: unknown, specFormat: string | null): unknown[] {
  if (!isObject(spec)) return [];
  if (specFormat === "X402Manifest") {
    return Array.isArray(spec.resources) ? spec.resources : [];
  }
  if (specFormat !== "X402Discovery") return [];
  for (const key of LIST_KEYS) {
    const list = spec[key];
    if (Array.isArray(list)) return list;
  }
  return [];
}

/** `GET /x` or `https://...` to a method and an absolute https URL. */
function resolveTarget(
  raw: string,
  origin: string | null,
): { url: string; method: string | null } | null {
  const match = TARGET_PATTERN.exec(raw.trim());
  if (!match) return null;
  const [, method, target] = match;
  let absolute: string;
  if (target.startsWith("/")) {
    // "//host" and "/\host" name another host.
    if (origin === null || /^\/[/\\]/.test(target)) return null;
    absolute = origin + target;
  } else {
    absolute = target;
  }
  const url = normalizeResourceUrl(absolute);
  if (url === null) return null;
  // A path must stay on the discovery origin after URL normalisation.
  if (target.startsWith("/") && new URL(url).origin !== origin) return null;
  return { url, method: method ?? null };
}

function methodOf(...candidates: (string | null | undefined)[]) {
  const named = candidates
    .filter((value): value is string => typeof value === "string")
    .map((value) => value.toUpperCase());
  if (new Set(named).size > 1) return null;
  const method = named[0] ?? "GET";
  return method === "GET" || method === "POST" ? method : null;
}

function inputSchemaOf(entry: JsonObject): JsonObject | null {
  if (isObject(entry.inputSchema)) return entry.inputSchema;
  const bazaar = isObject(entry.extensions) ? entry.extensions.bazaar : null;
  if (isObject(bazaar) && isObject(bazaar.schema)) return bazaar.schema;
  return null;
}

function priceHintOf(entry: JsonObject): string | null {
  const accepts = Array.isArray(entry.accepts) ? entry.accepts[0] : null;
  if (!isObject(accepts)) return null;
  const amount = accepts.maxAmountRequired ?? accepts.amount ?? accepts.price;
  if (typeof amount !== "string" && typeof amount !== "number") return null;
  const asset =
    typeof accepts.asset === "string" ? ` ${accepts.asset.slice(0, 80)}` : "";
  return `${String(amount).slice(0, 40)}${asset}`;
}

function originOf(discoveryUrl: string | null): string | null {
  if (discoveryUrl === null) return null;
  const url = normalizeResourceUrl(discoveryUrl);
  return url === null ? null : new URL(url).origin;
}

/** Every payable resource in the synced spec, first entry wins on duplicates. */
export function listX402Resources(agent: {
  spec: unknown;
  specFormat: string | null;
  x402ResourcesUrl: string | null;
}): X402Resource[] {
  const origin = originOf(agent.x402ResourcesUrl);
  const seen = new Set<string>();
  const resources: X402Resource[] = [];
  for (const entry of entriesOf(agent.spec, agent.specFormat)) {
    const record = isObject(entry) ? entry : null;
    const raw =
      typeof entry === "string"
        ? entry
        : [record?.resource, record?.url, record?.path].find(
            (value): value is string => typeof value === "string",
          );
    if (raw === undefined) continue;
    const target = resolveTarget(raw, origin);
    if (target === null) continue;
    const method = methodOf(
      target.method,
      typeof record?.method === "string" ? record.method : null,
    );
    if (method === null) continue;
    const key = `${method} ${target.url}`;
    if (seen.has(key)) continue;
    seen.add(key);
    resources.push({
      resource: target.url,
      method,
      description:
        typeof record?.description === "string" ? record.description : null,
      inputSchema: record ? inputSchemaOf(record) : null,
      priceHint: record ? priceHintOf(record) : null,
    });
  }
  return resources;
}

/** The listed resource the bot asked for, or null when it is not listed. */
export function findListedX402Resource(
  resources: readonly X402Resource[],
  resource: string,
  method: X402ResourceMethod,
): X402Resource | null {
  const url = normalizeResourceUrl(resource);
  if (url === null) return null;
  return (
    resources.find((item) => item.resource === url && item.method === method) ??
    null
  );
}
