import { OpenAPIHono, z } from "@hono/zod-openapi";
import { describe, expect, it } from "vitest";

import apiV1 from "./index.js";

interface Schema {
  $ref?: string;
  type?: string | string[];
  properties?: Record<string, Schema>;
}

/**
 * `.nullable()` on a named schema drops `| null` from the document, so the
 * generated client transformer reads the object without a guard and throws.
 * Fix a failure with `z.union([schema, z.null()])`.
 */
describe("nullable named schemas", () => {
  it("all keep null in the OpenAPI document", () => {
    const seen = new Set<unknown>();
    const nullables = new Map<z.ZodType, string>();
    const walk = (node: unknown, path: string) => {
      if (!node || typeof node !== "object" || seen.has(node)) return;
      seen.add(node);
      if (node instanceof z.ZodType) {
        const def = node._zod.def;
        if (def.type === "nullable") nullables.set(node, path);
        if (def.type === "lazy")
          walk((def as z.core.$ZodLazyDef).getter(), path);
        walk(def, path);
        return;
      }
      for (const [key, value] of Object.entries(node)) {
        walk(value, `${path}.${key}`);
      }
    };
    for (const definition of apiV1.openAPIRegistry.definitions) {
      walk(
        definition,
        definition.type === "route"
          ? `${definition.route.method} ${definition.route.path}`
          : definition.type,
      );
    }

    const probe = new OpenAPIHono();
    const paths = [...nullables].map(([schema, path], index) => {
      probe.openAPIRegistry.register(
        `Probe${index}`,
        z.object({ value: schema }),
      );
      return path;
    });
    const components = probe.getOpenAPI31Document({
      openapi: "3.1.0",
      info: { title: "probe", version: "1" },
    }).components?.schemas as Record<string, Schema> | undefined;

    // A bare reference is fine only when the component itself allows null.
    const dropped = paths.filter((_, index) => {
      const ref = components?.[`Probe${index}`]?.properties?.value?.$ref;
      const target = ref && components?.[ref.split("/").at(-1) ?? ""];
      return target && !JSON.stringify(target.type ?? "").includes('"null"');
    });

    expect(nullables.size).toBeGreaterThan(100);
    expect(dropped).toEqual([]);
  });
});
