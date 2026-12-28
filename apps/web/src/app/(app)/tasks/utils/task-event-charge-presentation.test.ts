import { describe, expect, it } from "vitest";

import {
  formatTaskEventComment,
  getTaskEventChargePresentation,
  isInternalTaskActivityEvent,
} from "./task-event-charge-presentation";

describe("formatTaskEventComment", () => {
  it("strips the internal trailing Start reference UUID on RUNNING events", () => {
    expect(
      formatTaskEventComment(
        "SEO audit started.\n\nStart reference: 93bbe835-e1fc-43a6-89b2-bd06145cbe8a",
        "RUNNING",
      ),
    ).toBe("SEO audit started.");
    expect(
      formatTaskEventComment(
        "SEO audit started.\r\n\r\nStart reference: 93bbe835-e1fc-43a6-89b2-bd06145cbe8a\r\n",
        "RUNNING",
      ),
    ).toBe("SEO audit started.");
  });

  it("keeps Start reference lines on non-RUNNING events or non-UUID values", () => {
    const withUuid =
      "Note\n\nStart reference: 93bbe835-e1fc-43a6-89b2-bd06145cbe8a";
    expect(formatTaskEventComment(withUuid, null)).toBe(withUuid);
    expect(formatTaskEventComment(withUuid, "COMPLETED")).toBe(withUuid);
    expect(
      formatTaskEventComment("Note\n\nStart reference: manual-note", "RUNNING"),
    ).toBe("Note\n\nStart reference: manual-note");
  });

  it("returns null when only whitespace or the Start reference footer remains", () => {
    expect(formatTaskEventComment("   ", "RUNNING")).toBeNull();
    expect(
      formatTaskEventComment(
        "\n\nStart reference: 93bbe835-e1fc-43a6-89b2-bd06145cbe8a",
        "RUNNING",
      ),
    ).toBeNull();
  });
});

describe("isInternalTaskActivityEvent", () => {
  it("hides internal SEO cost-pending worker comments when status-less and charge-less", () => {
    expect(
      isInternalTaskActivityEvent({
        comment:
          "The audit is finished. We are checking the final cost, then we attach the report. No credits are charged until then.",
        status: null,
        credits: null,
      }),
    ).toBe(true);
    expect(
      isInternalTaskActivityEvent({
        comment:
          "The audit finished. Its final price is pending while we verify the cost receipts. No credits have been charged.",
        status: null,
        credits: null,
      }),
    ).toBe(true);
  });

  it("keeps regular comments, status changes, and charged events visible", () => {
    expect(
      isInternalTaskActivityEvent({
        comment: "Your SEO audit is ready.",
        status: null,
        credits: null,
      }),
    ).toBe(false);
    expect(
      isInternalTaskActivityEvent({
        comment:
          "The audit is finished. We are checking the final cost, then we attach the report. No credits are charged until then.",
        status: "RUNNING",
        credits: null,
      }),
    ).toBe(false);
    expect(
      isInternalTaskActivityEvent({
        comment:
          "The audit is finished. We are checking the final cost, then we attach the report. No credits are charged until then.",
        status: null,
        credits: 750,
      }),
    ).toBe(false);
  });
});

describe("getTaskEventChargePresentation", () => {
  it.each([
    {
      name: "credit-only settled",
      event: {
        comment: null,
        status: null,
        credits: 5,
        transactionId: "txn_1",
      },
      expected: {
        hasComment: false,
        hasCharge: true,
        isAttemptedCharge: false,
        actionKind: "charged",
        shouldShowSecondaryChargeLine: false,
      },
    },
    {
      name: "credit-only attempted",
      event: {
        comment: null,
        status: null,
        credits: 4,
        transactionId: null,
      },
      expected: {
        hasComment: false,
        hasCharge: true,
        isAttemptedCharge: true,
        actionKind: "charged",
        shouldShowSecondaryChargeLine: false,
      },
    },
    {
      name: "pause status with attempted charge",
      event: {
        comment: null,
        status: "OUT_OF_CREDITS",
        credits: 3,
        transactionId: null,
      },
      expected: {
        hasComment: false,
        hasCharge: true,
        isAttemptedCharge: true,
        actionKind: "updatedStatus",
        shouldShowSecondaryChargeLine: true,
      },
    },
    {
      name: "comment with settled charge",
      event: {
        comment: "Shared update",
        status: null,
        credits: 2,
        transactionId: "txn_2",
      },
      expected: {
        hasComment: true,
        hasCharge: true,
        isAttemptedCharge: false,
        actionKind: "commented",
        shouldShowSecondaryChargeLine: true,
      },
    },
    {
      name: "status only",
      event: {
        comment: null,
        status: "RUNNING",
        credits: null,
        transactionId: null,
      },
      expected: {
        hasComment: false,
        hasCharge: false,
        isAttemptedCharge: false,
        actionKind: "updatedStatus",
        shouldShowSecondaryChargeLine: false,
      },
    },
    {
      name: "blank comment with settled charge treated as credit-only",
      event: {
        comment: "   ",
        status: null,
        credits: 4,
        transactionId: "txn_blank",
      },
      expected: {
        hasComment: false,
        hasCharge: true,
        isAttemptedCharge: false,
        actionKind: "charged",
        shouldShowSecondaryChargeLine: false,
      },
    },
    {
      name: "no comment status or charge",
      event: {
        comment: null,
        status: null,
        credits: null,
        transactionId: null,
      },
      expected: {
        hasComment: false,
        hasCharge: false,
        isAttemptedCharge: false,
        actionKind: "updatedStatus",
        shouldShowSecondaryChargeLine: false,
      },
    },
    {
      name: "status with comment and settled charge uses updatedStatus",
      event: {
        comment: "Your SEO audit is ready.",
        status: "COMPLETED",
        credits: 750,
        transactionId: "txn_750",
      },
      expected: {
        hasComment: true,
        hasCharge: true,
        isAttemptedCharge: false,
        actionKind: "updatedStatus",
        shouldShowSecondaryChargeLine: true,
      },
    },
    {
      name: "RUNNING status with only Start reference footer treats comment as empty",
      event: {
        comment: "\n\nStart reference: 93bbe835-e1fc-43a6-89b2-bd06145cbe8a",
        status: "RUNNING",
        credits: null,
        transactionId: null,
      },
      expected: {
        hasComment: false,
        hasCharge: false,
        isAttemptedCharge: false,
        actionKind: "updatedStatus",
        shouldShowSecondaryChargeLine: false,
      },
    },
    {
      name: "creation event reads as created the task",
      event: {
        comment: null,
        status: "CREATED",
        credits: null,
        transactionId: null,
      },
      expected: {
        hasComment: false,
        hasCharge: false,
        isAttemptedCharge: false,
        actionKind: "createdTask",
        shouldShowSecondaryChargeLine: false,
      },
    },
  ] as const)("$name", ({ event, expected }) => {
    expect(getTaskEventChargePresentation(event)).toEqual(expected);
  });
});
