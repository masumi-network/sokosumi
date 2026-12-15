/**
 * Pure helpers for the X402 job input
 * `{ request: { resource, method, query, body }, x402: { payTo, amount, asset, network } }`.
 */

const USDC_BASE_ASSET = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const BASE_NETWORK = "eip155:8453";
const USDC_DECIMALS = 6;

export interface X402RequestSummary {
  method: string;
  endpoint: string;
  query: { key: string; value: string }[];
  body: string | null;
  paid:
    | { kind: "usdc-base"; amount: string }
    | { kind: "raw"; amount: string; asset: string };
  technical: {
    payTo: string;
    asset: string;
    network: string;
    rawRequest: string;
  };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function display(value: unknown): string {
  return typeof value === "string" ? value : JSON.stringify(value);
}

export function shortAddress(value: string): string {
  return value.length > 14
    ? `${value.slice(0, 6)}...${value.slice(-4)}`
    : value;
}

/** Base-unit integer string to a decimal string, at least 2 decimals. */
export function formatUsdcAmount(baseUnits: string): string | null {
  if (!/^\d+$/.test(baseUnits)) return null;
  const padded = baseUnits.padStart(USDC_DECIMALS + 1, "0");
  const whole = padded.slice(0, -USDC_DECIMALS).replace(/^0+(?=\d)/, "");
  const fraction = padded.slice(-USDC_DECIMALS).replace(/0+$/, "");
  return `${whole}.${fraction.padEnd(2, "0")}`;
}

export function parseX402Request(
  raw: string | null,
): X402RequestSummary | null {
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isPlainObject(parsed)) return null;
  const { request, x402 } = parsed;
  if (!isPlainObject(request) || !isPlainObject(x402)) return null;

  const resource = str(request.resource);
  if (!resource) return null;
  let path = resource;
  try {
    const url = new URL(resource);
    path = `${url.pathname}${url.search}`;
  } catch {
    // Keep the raw resource when it is not an absolute URL.
  }
  const method = (str(request.method) || "GET").toUpperCase();

  const query = isPlainObject(request.query)
    ? Object.entries(request.query).map(([key, value]) => ({
        key,
        value: display(value),
      }))
    : [];
  const body =
    request.body === null || request.body === undefined
      ? null
      : display(request.body);

  const amount =
    typeof x402.amount === "number" && Number.isFinite(x402.amount)
      ? String(x402.amount)
      : str(x402.amount);
  const asset = str(x402.asset);
  const network = str(x402.network);
  const usdc =
    asset.toLowerCase() === USDC_BASE_ASSET && network === BASE_NETWORK
      ? formatUsdcAmount(amount)
      : null;

  return {
    method,
    endpoint: `${method} ${path}`,
    query,
    body,
    paid: usdc
      ? { kind: "usdc-base", amount: usdc }
      : {
          kind: "raw",
          amount: amount || "-",
          asset: shortAddress(asset) || "-",
        },
    technical: {
      payTo: str(x402.payTo),
      asset,
      network,
      rawRequest: JSON.stringify(request, null, 2),
    },
  };
}
