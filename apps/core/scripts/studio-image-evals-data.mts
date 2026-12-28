import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

export const fixtures = fileURLToPath(
  new URL("./fixtures/studio-image-evals/", import.meta.url),
);
export const repo = fileURLToPath(new URL("../../../", import.meta.url));
export const entryPoints = {
  "studio-chat": "apps/web/agents/image-studio/agent/channels/eve.ts",
  cuso: "apps/core/src/services/cmo-media-maker.service.ts#advanceCmoMedia",
};
const file = z.string().regex(/^[a-z0-9-]+\.png$/);
const id = z.string().regex(/^[a-z0-9-]+$/);
const reference = z.discriminatedUnion("role", [
  z.object({ role: z.literal("parent"), caseId: id }),
  z.object({ role: z.enum(["logo", "sku", "mascot", "layout"]), file }),
]);
export const dimensions = [
  "brief_adherence",
  "brand_fit",
  "composition",
  "text_quality",
  "product_fidelity",
  "ad_effectiveness",
] as const;
const brandSchema = z.object({
  name: z.string(),
  colors: z.array(z.string()),
  fonts: z.array(z.string()),
  style: z.string().optional(),
  memory: z.string().optional(),
  designMd: z.string().optional(),
  approvedLines: z.array(z.string()).optional(),
  logo: file.optional(),
  layout: file.optional(),
  products: z
    .array(z.object({ name: z.string(), file, description: z.string() }))
    .optional(),
});
const caseSchema = z.strictObject({
  id,
  suites: z.array(z.enum(["baseline", "full", "brand-10", "studio-10"])).min(1),
  surface: z.enum(["studio-chat", "cuso"]),
  tags: z.array(z.string()),
  brand: brandSchema.optional(),
  references: z.array(reference),
  prompt: z.string().min(1),
  estimatedUsd: z.number().nonnegative(),
  rubric: z.array(z.enum(dimensions)).min(1),
  expected: z.strictObject({
    aspectRatio: z.string().regex(/^\d+:\d+$/),
    resolution: z.enum(["0.5K", "1K", "2K"]),
    format: z.enum(["png", "jpeg", "webp"]),
    lines: z.array(z.string()),
    cutout: z.boolean().optional(),
    exports: z.array(z.enum(["4:5", "9:16"])).optional(),
    placementOnly: z.string().optional(),
    safeArea: z
      .object({
        left: z.number(),
        right: z.number(),
        top: z.number(),
        bottom: z.number(),
      })
      .optional(),
    allowedText: z.array(z.string()).default([]),
    noText: z.boolean(),
    tools: z.array(z.string()),
    models: z.array(z.string()).min(1),
    jobs: z.tuple([z.int().nonnegative(), z.int().nonnegative()]),
    parent: id.nullable(),
  }),
});
export type Case = z.infer<typeof caseSchema>;
export async function casesFile() {
  const data = z
    .object({
      version: z.literal(1),
      brand: z.object({
        name: z.string(),
        colors: z.array(z.string()),
        fonts: z.array(z.string()),
      }),
      cases: z.array(caseSchema),
    })
    .parse(JSON.parse(await readFile(join(fixtures, "cases.json"), "utf8")));
  const seen = new Set<string>();
  for (const c of data.cases) {
    if (
      seen.has(c.id) ||
      (c.expected.parent && !seen.has(c.expected.parent)) ||
      (c.expected.noText && c.expected.lines.length)
    )
      throw Error("Invalid case ordering, ID or copy constraint: " + c.id);
    seen.add(c.id);
  }
  return data;
}
export function selectCases(
  cases: Case[],
  suite: string,
  surface: string,
  caseId?: string,
) {
  if (
    !["baseline", "all", "brand-10", "studio-10"].includes(suite) ||
    !["all", "studio-chat", "cuso"].includes(surface)
  )
    throw Error("Invalid suite or surface");
  const requested = caseId?.split(",");
  if (requested?.some((id) => !cases.some((c) => c.id === id)))
    throw Error("Unknown case ID");
  const selected = cases.filter(
    (c) =>
      c.suites.includes(
        suite === "all" ? "full" : (suite as Case["suites"][number]),
      ) &&
      (surface === "all" || surface === c.surface) &&
      (!requested || requested.includes(c.id)),
  );
  if (!selected.length) throw Error("No matching cases");
  const ids = new Set(selected.map((c) => c.id));
  for (const c of cases.toReversed())
    if (ids.has(c.id) && c.expected.parent) ids.add(c.expected.parent);
  return cases.filter((c) => ids.has(c.id));
}
export function gatewayAuthMode(apiKey?: string, oidcToken?: string) {
  const usable = (value?: string) =>
    Boolean(
      value?.trim() &&
        !/placeholder|redacted|sensitive|encrypted/i.test(value.trim()),
    );
  if (usable(apiKey)) return "api-key";
  if (usable(oidcToken)) return "oidc";
  return undefined;
}

export function hash(bytes: Buffer | string) {
  return createHash("sha256").update(bytes).digest("hex");
}
export type Evidence = {
  case: Case;
  sha: string;
  mode: "live" | "plan";
  entryPoint: string;
  status: "planned" | "running" | "completed" | "failed" | "blocked";
  references: {
    role: Case["references"][number]["role"];
    file: string;
    hash: string;
    id?: string;
  }[];
  artifacts: {
    role: string;
    file: string;
    assetId?: string;
    parentId?: string | null;
    sha256?: string;
    width?: number;
    height?: number;
    format?: string;
    placement?: string;
    overlayAudit?: {
      logoPixels: number;
      retainedLogoPixels: number;
      headlinePixels: number;
      headlineInsideBand: boolean;
      copyAuditFile: string;
    };
    verdict?: unknown;
  }[];
  jobs: {
    id: string;
    model: string;
    endpoint: string;
    debitId?: string;
    status: string;
    parentId: string | null;
    references: string[];
    settings: Record<string, unknown>;
    snapshot: unknown;
    error: string | null;
    credits: string | null;
  }[];
  tools: string[];
  events: unknown[];
  provider: unknown[];
  debitIds?: string[];
  router?: unknown;
  pick?: {
    chosenJobId: string | null;
    candidateJobIds: string[];
    reason: string;
    costUsd: number;
  };
  timings?: Record<string, number>;
  judge?: unknown;
  elapsedMs?: number;
  error?: string;
  reservedUsd?: number;
  parentId?: string;
  finalJobId?: string;
};
export function sanitize(value: unknown): unknown {
  if (typeof value === "string")
    return value
      .replace(/(?:https?:\/\/|data:[^\s]*;base64,)[^\s"'<>]+/gi, "[resource]")
      .replace(/(?:Bearer|Key)\s+[A-Za-z0-9._+/=-]+/gi, "[credential]");
  if (Array.isArray(value)) return value.map(sanitize);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value)
        .filter(
          ([k]) =>
            !/(?:authorization|token$|secret|cookie|api.?key|headers)/i.test(k),
        )
        .map(([k, v]) => [k, sanitize(v)]),
    );
  return typeof value === "bigint" ? String(value) : value;
}
