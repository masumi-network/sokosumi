import { OpenAPIHono } from "@hono/zod-openapi";
import { describe, expect, it } from "vitest";

import {
  adminSokoBotActionRequestSchema,
  adminSokoBotVersionMigrationRequestSchema,
  sokoBotSchema,
} from "./soko-bot.schema";
import { sokoBotStateSchema } from "./soko-bot-scope.schema";

describe("adminSokoBotActionRequestSchema", () => {
  it("requires a caller-owned operation id", () => {
    expect(() =>
      adminSokoBotActionRequestSchema.parse({
        action: "PAUSE",
        reason: "Investigate",
      }),
    ).toThrow();
    expect(
      adminSokoBotActionRequestSchema.parse({
        operationId: "support-pause-01960001",
        action: "PAUSE",
        reason: "Investigate",
      }),
    ).toMatchObject({ operationId: "support-pause-01960001" });
  });

  it("will not move a bot without saying where to", () => {
    expect(() =>
      adminSokoBotActionRequestSchema.parse({
        operationId: "migrate-01960001",
        action: "SET_VERSION",
        reason: "Bring onto the current prompt",
      }),
    ).toThrow(/SET_VERSION requires versionId/);
  });

  it("takes a built-in id and an authored slug alike", () => {
    for (const versionId of ["v16", "steadier-hand"]) {
      expect(
        adminSokoBotActionRequestSchema.parse({
          operationId: `migrate-${versionId}`,
          action: "SET_VERSION",
          versionId,
          reason: "Bring onto the current prompt",
        }),
      ).toMatchObject({ versionId });
    }
  });

  it("takes a note only on NOTIFY_OWNER, and always with one", () => {
    const request = {
      operationId: "note-01960001",
      reason: "Tell the owner what we changed",
    };
    const notice = { title: "We updated your plan", lines: ["One line."] };
    expect(
      adminSokoBotActionRequestSchema.parse({
        ...request,
        action: "NOTIFY_OWNER",
        notice,
      }),
    ).toMatchObject({ notice });
    for (const bad of [
      { action: "NOTIFY_OWNER" },
      { action: "PAUSE", notice },
    ]) {
      expect(
        adminSokoBotActionRequestSchema.safeParse({ ...request, ...bad })
          .success,
      ).toBe(false);
    }
  });

  it("refuses a version on an action that does not move one", () => {
    // Otherwise a mistyped action would read as accepted and do something
    // else entirely to somebody's bot.
    expect(() =>
      adminSokoBotActionRequestSchema.parse({
        operationId: "support-pause-01960001",
        action: "PAUSE",
        versionId: "v16",
        reason: "Investigate",
      }),
    ).toThrow(/versionId is only valid for SET_VERSION/);
  });
});

describe("adminSokoBotVersionMigrationRequestSchema", () => {
  it("treats an absent source version as the whole fleet", () => {
    const parsed = adminSokoBotVersionMigrationRequestSchema.parse({
      toVersionId: "v16",
      reason: "Fleet is two versions behind",
    });
    expect(parsed.toVersionId).toBe("v16");
    // Absent, not empty: the service reads this as "no filter" and moves every
    // live bot, so an empty string here would silently match nothing.
    expect(parsed.fromVersionId).toBeUndefined();
  });

  it("keeps the reason mandatory, the same as a single-bot action", () => {
    expect(() =>
      adminSokoBotVersionMigrationRequestSchema.parse({
        toVersionId: "v16",
      }),
    ).toThrow();
  });

  it("takes no operation id: every run is a fresh attempt", () => {
    // A caller-supplied id would make a retry replay each bot's recorded
    // outcome, and the bots worth retrying are exactly the ones that failed.
    expect(() =>
      adminSokoBotVersionMigrationRequestSchema.parse({
        operationId: "fleet-v16-2026-09-02",
        toVersionId: "v16",
        reason: "Fleet is two versions behind",
      }),
    ).toThrow();
  });
});

describe("sokoBotStateSchema", () => {
  it("requires the nullable bot field", () => {
    expect(sokoBotStateSchema.parse({ sokoBot: null })).toEqual({
      sokoBot: null,
    });
    expect(sokoBotStateSchema.safeParse({}).success).toBe(false);
    expect(sokoBotStateSchema.safeParse({ sokoBot: "invalid" }).success).toBe(
      false,
    );
  });

  it.each([true, false])(
    "keeps nullability local regardless of registration order (%s)",
    (stateFirst) => {
      const app = new OpenAPIHono();
      const schemas = stateFirst
        ? [sokoBotStateSchema, sokoBotSchema]
        : [sokoBotSchema, sokoBotStateSchema];
      for (const schema of schemas) {
        app.openAPIRegistry.register(
          schema === sokoBotStateSchema ? "SokoBotState" : "SokoBot",
          schema,
        );
      }
      const doc = app.getOpenAPI31Document({
        openapi: "3.1.0",
        info: { title: "Test", version: "1.0.0" },
      });
      expect(doc.components?.schemas?.SokoBot).toMatchObject({
        type: "object",
      });
      // A standalone null branch in anyOf makes Swift codegen omit this field.
      expect(doc.components?.schemas?.SokoBotState).toMatchObject({
        required: ["sokoBot"],
        properties: {
          sokoBot: {
            type: ["object", "null"],
            properties: { id: { type: "string", format: "uuid" } },
          },
        },
      });
      expect(doc.components?.schemas?.SokoBotState).not.toHaveProperty(
        "properties.sokoBot.anyOf",
      );
      expect(sokoBotSchema.safeParse(null).success).toBe(false);
    },
  );
});
