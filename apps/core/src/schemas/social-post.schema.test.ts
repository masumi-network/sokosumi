import { customerSocialPostPlanningSchema } from "@sokosumi/soko-bot";
import { describe, expect, it } from "vitest";

import {
  createSocialPostRequestSchema,
  scheduleSocialPostRequestSchema,
  socialPostLastAttemptSchema,
  socialPostSchema,
  updateSocialPostRequestSchema,
} from "./social-post.schema";

describe("customer social post planning", () => {
  const stored = {
    id: "entry-1",
    title: "Why we forge by hand",
    format: "image",
    humanReview: {
      status: "approved",
      reviewerName: "Alexa",
      reviewedAt: "2026-12-29T10:00:00.000Z",
      reviewedBy: { kind: "person", name: "staff@example.com" },
      reason: "Internal: rule says no faces",
    },
    reviewHistory: [
      {
        action: "rewritten",
        at: "2026-12-29T09:00:00.000Z",
        by: { kind: "person", name: "staff@example.com" },
        reason: "Internal reason",
        textBefore: "old",
        textAfter: "new",
      },
    ],
    humanCall: {
      status: "open",
      note: "Staff only question",
      flaggedAt: "2026-12-29T09:30:00.000Z",
      by: { kind: "agent", name: "Review agent" },
    },
  };

  it("keeps the Alexa badge but none of who reviewed, why, history or flags", () => {
    const planning = customerSocialPostPlanningSchema.parse(stored);
    expect(planning.humanReview).toEqual({
      status: "approved",
      reviewerName: "Alexa",
      reviewedAt: "2026-12-29T10:00:00.000Z",
    });
    const text = JSON.stringify(planning);
    for (const leak of [
      "reviewHistory",
      "humanCall",
      "reviewedBy",
      "staff@example.com",
      "Internal",
      "Staff only question",
    ]) {
      expect(text).not.toContain(leak);
    }
  });

  it("is the planning shape of the customer social post response", () => {
    expect(
      Object.keys(
        socialPostSchema.shape.planning.unwrap().unwrap().shape,
      ).sort(),
    ).toEqual(Object.keys(customerSocialPostPlanningSchema.shape).sort());
  });
});

const FUTURE = "2026-11-01T12:00:00.000Z";

describe.each([
  ["create", createSocialPostRequestSchema],
  ["update", updateSocialPostRequestSchema],
])("%s weighted request bounds", (_name, schema) => {
  it.each([
    ["post emoji", { text: "👨‍👩‍👧‍👦".repeat(12_500) }],
    [
      "first-comment emoji",
      { text: "Hi", firstComment: "👨‍👩‍👧‍👦".repeat(12_500) },
    ],
    [
      "first-comment URL",
      {
        text: "Hi",
        firstComment: `${"a".repeat(24_976)} https://example.com/long-path`,
      },
    ],
  ])("accepts 25,000 weighted X characters in %s", (_name, input) => {
    expect(schema.safeParse({ ...input, revision: 0 }).success).toBe(true);
  });

  it("rejects first comments exceeding every provider's limit", () => {
    expect(
      schema.safeParse({
        text: "Hi",
        firstComment: "a".repeat(25_001),
        revision: 0,
      }).success,
    ).toBe(false);
  });
});

it("returns an attempt blocked by Project close through the public schema", () => {
  expect(
    socialPostLastAttemptSchema.parse({
      attempt: 1,
      trigger: "scheduler",
      outcome: "project_closed",
      errorKind: null,
      providerOutcome: null,
      finishedAt: FUTURE,
    }).outcome,
  ).toBe("project_closed");
});

describe("createSocialPostRequestSchema timezone", () => {
  it.each(["Europe/Zurich", "America/New_York", "UTC", "Etc/UTC"])(
    "accepts %s",
    (timezone) => {
      expect(
        createSocialPostRequestSchema.safeParse({
          text: "Hello",
          timezone,
        }).success,
      ).toBe(true);
    },
  );

  it.each(["Mars/Olympus", "America/New York", " Europe/Zurich"])(
    "rejects %s",
    (timezone) => {
      expect(
        createSocialPostRequestSchema.safeParse({
          text: "Hello",
          timezone,
        }).success,
      ).toBe(false);
    },
  );
});

describe("scheduleSocialPostRequestSchema timezone", () => {
  it("accepts an optional valid zone", () => {
    expect(
      scheduleSocialPostRequestSchema.safeParse({
        scheduledAt: FUTURE,
        revision: 0,
        timezone: "Europe/Prague",
      }).success,
    ).toBe(true);
  });

  it("rejects an invalid zone", () => {
    expect(
      scheduleSocialPostRequestSchema.safeParse({
        scheduledAt: FUTURE,
        revision: 0,
        timezone: "Mars/Olympus",
      }).success,
    ).toBe(false);
  });
});
