// @vitest-environment happy-dom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type {
  ManagedGoogleAds,
  ManagedGoogleState,
} from "../lib/managed-google";
import { cmoOverview } from "../test-fixtures/cmo";
import { richPlan } from "../test-fixtures/onboarding";
import { ManagedGoogle } from "./managed-google";

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

function result(patch: Partial<ManagedGoogleState> = {}) {
  const state: ManagedGoogleState = {
    status: "new",
    monthlyCapCents: null,
    tracking: false,
    ...patch,
  };
  return { state, error: null };
}

async function render(
  managedGoogleAds: ManagedGoogleAds,
  viewerCanApprove = true,
) {
  await act(async () =>
    root.render(
      <ManagedGoogle
        overview={cmoOverview({ viewerCanApprove, approvedStrategy: richPlan })}
        managedGoogleAds={managedGoogleAds}
      />,
    ),
  );
}

function field(name: string) {
  const input = host.querySelector<HTMLInputElement>(`[name="${name}"]`);
  if (!input) throw new Error(`Missing ${name}`);
  return input;
}

function press(label: string) {
  const button = [...host.querySelectorAll("button")].find(
    (node) => node.textContent === label,
  );
  if (!button) throw new Error(`No button ${label}`);
  return act(async () => button.click());
}

it("keeps contact and account details out of the read-only view", async () => {
  const manage = vi.fn<ManagedGoogleAds>(async () =>
    result({ status: "email", email: "owner@example.org" }),
  );
  await render(manage, false);
  expect(manage).not.toHaveBeenCalled();
  expect(host.textContent).toBe("");
});

it("saves the exact USD cents and tag choice before the owner can apply, without reinterpreting a foreign currency", async () => {
  const manage = vi.fn<ManagedGoogleAds>(async (input) =>
    result({
      monthlyCapCents: input.action === "refresh" ? null : 10001,
      tracking: input.action === "tracking",
    }),
  );
  await render(manage);
  expect(field("limit").value).toBe("");
  field("limit").value = "100.01";
  field("tracking").click();
  // happy-dom validates step with floating-point modulo, rejecting valid cents.
  await act(async () => {
    field("limit").form?.dispatchEvent(
      new Event("submit", { bubbles: true, cancelable: true }),
    );
  });
  expect(manage.mock.calls).toEqual([
    [{ action: "refresh" }],
    [{ action: "limit", monthlyCapCents: 10001 }],
    [{ action: "tracking", enabled: true }],
  ]);
  expect(field("acceptFee").checked).toBe(false);
  await act(async () => {
    const country = field("country");
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )?.set?.call(country, "us");
    country.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(field("taxCertificate").required).toBe(true);
  await act(async () =>
    host.querySelector<HTMLInputElement>('[value="individual"]')?.click(),
  );
  expect(host.querySelector('[name="taxCertificate"]')).toBeNull();
  expect(host.querySelector('[name="vatId"]')).toBeNull();
});

it("allows resending the code without a code, and preserves a leading zero when verifying", async () => {
  const manage = vi.fn<ManagedGoogleAds>(async (input) =>
    result({
      status: input.action === "verify" ? "pending" : "email",
      email: "owner@example.org",
    }),
  );
  await render(manage);
  await press("Resend code");
  expect(manage).toHaveBeenLastCalledWith({ action: "resend" });
  field("code").value = "012345";
  await press("Verify email");
  expect(manage).toHaveBeenLastCalledWith({ action: "verify", code: "012345" });
  expect(host.textContent).toContain("under review");
});

it("keeps the owner's reply after a failed upload, then submits only the signed token and the current question", async () => {
  const manage = vi.fn<ManagedGoogleAds>(async (input) => {
    if (input.action === "upload")
      return result({
        status: "upload",
        upload: {
          url: "https://upload.example.org/document",
          token: "project-bound",
          maxBytes: 2000,
        },
      });
    if (input.action === "answer") return result({ status: "pending" });
    return result({
      status: "info",
      question: "case-123",
      message: "Which product are you advertising?",
    });
  });
  const put = vi
    .fn()
    .mockResolvedValueOnce({ ok: false })
    .mockResolvedValueOnce({ ok: true });
  vi.stubGlobal("fetch", put);
  await render(manage);
  const note = "Our new book";
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      "value",
    )?.set?.call(field("note"), note);
    field("note").dispatchEvent(new Event("input", { bubbles: true }));
  });
  const docs = new DataTransfer();
  docs.items.add(
    new File(["example"], "proof.pdf", { type: "application/pdf" }),
  );
  field("documents").files = docs.files;
  await press("Send answer");
  expect(host.querySelector('[role="alert"]')?.textContent).toContain(
    "upload failed",
  );
  expect(field("note").value).toBe(note);
  expect(put).toHaveBeenCalledWith(
    "https://upload.example.org/document",
    expect.objectContaining({
      method: "PUT",
      credentials: "omit",
      redirect: "error",
      headers: { "Content-Type": "application/pdf" },
    }),
  );
  expect(manage).toHaveBeenCalledTimes(2);
  await press("Send answer");
  expect(manage).toHaveBeenLastCalledWith({
    action: "answer",
    question: "case-123",
    note,
    documents: ["project-bound"],
  });
});

it.each([true, false])(
  "offers a top-up for a budget pause only (budgetPaused = %s)",
  async (budgetPaused) => {
    const manage = vi.fn<ManagedGoogleAds>(async () =>
      result({
        status: "paused",
        budgetPaused,
        monthlyCapCents: 30000,
        funding: {
          balanceCents: 0,
          availableCents: 0,
          reservedCents: 0,
          spendCents: 30000,
          updatedAt: "2026-12-17T10:00:00Z",
          holdReason: null,
        },
      }),
    );
    await render(manage);
    expect(Boolean(host.querySelector('input[name="amount"]'))).toBe(
      budgetPaused,
    );
    expect(host.textContent?.includes("Edit limit and tags")).toBe(
      budgetPaused,
    );
    if (budgetPaused) {
      await press("Edit limit and tags");
      expect(host.textContent).toContain(
        "Lowering the limit pauses running Google ads.",
      );
    }
    expect(manage.mock.calls).toEqual([[{ action: "refresh" }]]);
  },
);

it("does not grant ad funds from a checkout redirect", async () => {
  window.history.replaceState(null, "", "?adPayment=success");
  try {
    const manage = vi.fn<ManagedGoogleAds>(async () =>
      result({
        status: "ready",
        monthlyCapCents: 30000,
        funding: {
          balanceCents: 0,
          availableCents: 0,
          reservedCents: 0,
          spendCents: 0,
          updatedAt: "2026-12-17T10:00:00Z",
          holdReason: null,
        },
      }),
    );
    await render(manage);
    expect(host.textContent).toContain("Only confirmed payments");
    expect(host.textContent).toContain("$0.00 left");
    expect(manage.mock.calls).toEqual([[{ action: "refresh" }]]);
  } finally {
    window.history.replaceState(null, "", "/");
  }
});
it("rejects $4, accepts $5 and explains what happens to extra cents", async () => {
  const renewal = {
    currentCents: 0,
    nextCents: 0,
    roundsUpToDollar: true,
    maxAdBudgetCents: 250000,
    planCents: 20000,
    renewsAt: "2027-01-03T00:00:00Z",
  };
  const manage = vi.fn<ManagedGoogleAds>(async () => result({ renewal }));
  await render(manage);
  expect(host.textContent).toContain(
    "Extra cents carry over without raising your spending limit.",
  );
  const input = field("renewalBudget");
  const change = (value: string) =>
    act(async () => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )?.set?.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  await change("4");
  expect(input.getAttribute("aria-invalid")).toBe("true");
  expect(host.textContent).toContain(
    "Enter US$0 or a whole dollar amount from US$5",
  );
  await press("Save for next renewal");
  expect(manage).toHaveBeenCalledTimes(1);
  await change("5");
  expect(input.getAttribute("aria-invalid")).toBe("false");
  expect(host.textContent).toContain("US$205 before tax");
  await press("Save for next renewal");
  expect(manage).toHaveBeenLastCalledWith({
    action: "renewal",
    amountCents: 500,
  });
});

it("can stop next month's purchases before verification without changing the current cap", async () => {
  const renewal = {
    currentCents: 10000,
    nextCents: 10000,
    maxAdBudgetCents: 250000,
    roundsUpToDollar: true,
    planCents: 20000,
    renewsAt: "2027-01-03T00:00:00Z",
  };
  const manage = vi.fn<ManagedGoogleAds>(async (action) =>
    result({
      monthlyCapCents: 10000,
      renewal: {
        ...renewal,
        nextCents: action.action === "renewal" ? action.amountCents : 10000,
      },
    }),
  );
  await render(manage);
  expect(host.textContent).toContain("Your next budget is US$100");
  expect(host.textContent).not.toContain("Not saved yet");
  await press("Remove add-on");
  expect(host.textContent).toContain(
    "Removing the add-on keeps your plan and current spending limit in place.",
  );
  // Stopping is a choice until it is saved, and the screen says so.
  expect(host.textContent).toContain("Your next budget is US$100");
  expect(host.textContent).toContain("Not saved yet");
  expect(host.textContent).toContain("US$200 before tax");
  await press("Save for next renewal");
  expect(manage).toHaveBeenLastCalledWith({
    action: "renewal",
    amountCents: 0,
  });
  expect(host.textContent).toContain("covers the plan only");
  expect(host.textContent).not.toContain("Not saved yet");
  expect(host.textContent).toContain(
    "Your next monthly payment has been updated.",
  );
});

// Only a US dollar budget is the managed one, so an older EUR plan has none
// yet and every saved limit asks for it.
it.each([
  ["USD", 1],
  ["EUR", 2],
])(
  "sets the managed budget from the spending limit over a %s plan, in %s requests",
  async (currency, requests) => {
    const strategy = {
      ...richPlan,
      ads: { monthly: 200, currency, expect: "", without: "" },
    };
    const manage = vi.fn<ManagedGoogleAds>(async () =>
      result({ status: "ready", monthlyCapCents: 30000 }),
    );
    const set = vi.fn(async () => ({ overview: null, error: null }));
    await act(async () =>
      root.render(
        <ManagedGoogle
          overview={cmoOverview({ strategy, approvedStrategy: strategy })}
          managedGoogleAds={manage}
          budget={{
            set,
            onChange: vi.fn(),
            status: null,
            card: <p>own form</p>,
          }}
        />,
      ),
    );
    expect(host.textContent).not.toContain("own form");
    await press("Edit budget and tags");
    field("limit").value = "400";
    await act(async () =>
      host
        .querySelector("form")
        ?.dispatchEvent(
          new Event("submit", { bubbles: true, cancelable: true }),
        ),
    );
    expect(manage).toHaveBeenCalledWith({
      action: "limit",
      monthlyCapCents: 40000,
    });
    expect(set.mock.calls).toEqual([[400]]);
    // Saving again with the same limit asks for no strategy change.
    await press("Edit budget and tags");
    field("limit").value = "300";
    await act(async () =>
      host
        .querySelector("form")
        ?.dispatchEvent(
          new Event("submit", { bubbles: true, cancelable: true }),
        ),
    );
    expect(set).toHaveBeenCalledTimes(requests);
  },
);
