// @vitest-environment happy-dom

import type { CmoNewsletterState } from "@sokosumi/core-client";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import type { NewsletterActions } from "../../lib/newsletter";
import { NewsletterPage } from "./newsletter-page";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let container: HTMLDivElement | null = null;

afterEach(() => {
  act(() => {
    root?.unmount();
  });
  container?.remove();
  root = null;
  container = null;
});

function sampleState(
  overrides: Partial<CmoNewsletterState> = {},
): CmoNewsletterState {
  return {
    newsletter: {
      id: "nl-1",
      projectId: "proj-1",
      workspaceId: "ws-1",
      contactListId: null,
      name: "Acme Dispatch",
      senderName: "Acme",
      replyTo: "founder@acme.example",
      brand: {},
      welcomeEmailEnabled: false,
      welcomeSubject: null,
      welcomeBody: null,
      publicSlug: "acme-dispatch",
      createdAt: new Date("2026-11-01T10:00:00Z"),
      updatedAt: new Date("2026-11-01T10:00:00Z"),
    },
    defaultName: "Acme Newsletter",
    defaultSenderName: "Acme",
    defaultReplyTo: "founder@acme.example",
    subscriberCounts: {
      PENDING: 1,
      ACTIVE: 12,
      UNSUBSCRIBED: 0,
      BOUNCED: 0,
    },
    subscribers: [
      {
        id: "sub-1",
        email: "reader@acme.example",
        name: "Reader",
        status: "ACTIVE",
        source: "MANUAL",
        createdAt: new Date("2026-11-02T10:00:00Z"),
      },
    ],
    sendingDomain: {
      sendingDomain: {
        id: "dom-1",
        domain: "acme.example",
        fromAddress: "news@acme.example",
        status: "VERIFIED",
        dnsRecords: [],
        lastCheckedAt: new Date("2026-11-02T10:00:00Z"),
        failureReason: null,
        createdAt: new Date("2026-11-01T10:00:00Z"),
        warmup: {
          startedAt: new Date("2026-11-02T10:00:00Z"),
          day: 5,
          dailyCap: 1000,
          sentToday: 0,
          pausedAt: null,
          pauseReason: null,
        },
      },
      canManage: true,
      fallbackAvailable: false,
    },
    issues: [
      {
        id: "iss-1",
        newsletterId: "nl-1",
        projectId: "proj-1",
        workspaceId: "ws-1",
        subject: "November product notes",
        previewText: "What shipped this month",
        template: "TEXT",
        content: [{ type: "text", text: "Hello subscribers." }],
        status: "DRAFT",
        publicSlug: "november-product-notes",
        revision: 3,
        scheduledAt: null,
        timezone: null,
        sentAt: null,
        approvedByUserId: null,
        approvedByName: null,
        approvedAt: null,
        taskId: null,
        lastError: null,
        createdAt: new Date("2026-11-05T10:00:00Z"),
        updatedAt: new Date("2026-11-05T10:00:00Z"),
      },
    ],
    draftPieces: [],
    analytics: {
      sent: 24,
      delivered: 24,
      uniqueOpens: 12,
      uniqueClicks: 3,
      openRate: 0.5,
      clickRate: 0.125,
      unsubscribes: 0,
      bounces: 0,
    },
    viewerCanManage: true,
    isTestCopy: false,
    timeZone: "UTC",
    ...overrides,
  };
}

function makeActions(
  state: CmoNewsletterState,
  overrides: Partial<NewsletterActions> = {},
): NewsletterActions {
  return {
    loadNewsletter: vi.fn(async () => state),
    saveSettings: vi.fn(async () => ({ state, error: null })),
    addSubscriber: vi.fn(async () => ({ state, error: null })),
    importSubscribers: vi.fn(async () => ({
      result: {
        imported: 2,
        skippedExisting: 0,
        skippedUnsubscribed: 0,
        skippedBounced: 0,
        pendingConfirmation: 2,
        invalid: [],
      },
      state,
      error: null,
    })),
    createIssue: vi.fn(async () => ({ state, error: null })),
    updateIssue: vi.fn(async () => ({ state, error: null })),
    sendIssue: vi.fn(async () => ({ state, error: null })),
    sendTestIssue: vi.fn(async () => ({
      sentTo: "owner@acme.example",
      error: null,
    })),
    cancelIssue: vi.fn(async () => ({ state, error: null })),
    setSendingDomain: vi.fn(async () => ({ state, error: null })),
    verifySendingDomain: vi.fn(async () => ({ state, error: null })),
    ...overrides,
  };
}

async function mount(actions: NewsletterActions) {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root?.render(<NewsletterPage actions={actions} />);
  });
  return container;
}

function buttonNamed(host: HTMLElement, text: string): HTMLButtonElement {
  const match = [...host.querySelectorAll("button")].find(
    (button) => button.textContent?.trim() === text,
  );
  if (!match) throw new Error(`Button "${text}" not found`);
  return match;
}

it("renders sending status, analytics, and requires explicit confirmation naming recipients and sender before sending", async () => {
  const state = sampleState();
  const actions = makeActions(state);
  const host = await mount(actions);

  expect(host.textContent).toContain("12 active subscribers.");
  expect(host.textContent).toContain("Verified");
  expect(host.textContent).toContain("50%");

  await act(async () => {
    buttonNamed(host, "Approve & send").click();
  });
  // First click opens inline confirmation and must NOT send yet.
  expect(actions.sendIssue).not.toHaveBeenCalled();
  expect(host.textContent).toContain(
    'Send "November product notes" now to 12 active subscribers from news@acme.example?',
  );

  await act(async () => {
    buttonNamed(host, "Yes, send now").click();
  });
  expect(actions.sendIssue).toHaveBeenCalledWith("iss-1", { revision: 3 });
});

it("defaults CSV import consent to ASK and sends explicit consent choice", async () => {
  const state = sampleState();
  const actions = makeActions(state);
  const host = await mount(actions);

  await act(async () => {
    buttonNamed(host, "Import CSV").click();
  });
  const askRadio = host.querySelector<HTMLInputElement>(
    'input[type="radio"][value="ASK"]',
  );
  expect(askRadio?.checked).toBe(true);

  const textarea = host.querySelector<HTMLTextAreaElement>("#nl-csv");
  if (!textarea) throw new Error("CSV textarea not found");
  const setter = Object.getOwnPropertyDescriptor(
    HTMLTextAreaElement.prototype,
    "value",
  )?.set;
  await act(async () => {
    setter?.call(textarea, "a@acme.example\nb@acme.example");
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const form = textarea.closest("form");
  await act(async () => {
    form?.dispatchEvent(
      new Event("submit", { bubbles: true, cancelable: true }),
    );
  });
  expect(actions.importSubscribers).toHaveBeenCalledWith({
    csv: "email\na@acme.example\nb@acme.example",
    consent: "ASK",
  });
});

it("disables sending on test copies with a clear notice", async () => {
  const state = sampleState({ isTestCopy: true });
  const actions = makeActions(state);
  const host = await mount(actions);

  expect(host.textContent).toContain("This is a test copy.");
  const sendButtons = [...host.querySelectorAll("button")].filter(
    (button) => button.textContent?.trim() === "Approve & send",
  );
  expect(sendButtons).toHaveLength(0);
});

it("sends a test preview email to the owner even with zero active subscribers and shows confirmation", async () => {
  const state = sampleState({
    subscriberCounts: { PENDING: 0, ACTIVE: 0, UNSUBSCRIBED: 0, BOUNCED: 0 },
  });
  const actions = makeActions(state);
  const host = await mount(actions);

  expect(buttonNamed(host, "Approve & send").disabled).toBe(true);
  const testButton = buttonNamed(host, "Send test to me");
  expect(testButton.disabled).toBe(false);

  await act(async () => {
    testButton.click();
  });
  expect(actions.sendTestIssue).toHaveBeenCalledWith("iss-1");
  expect(host.querySelector('[role="status"]')?.textContent).toContain(
    "Test email sent to owner@acme.example.",
  );
});

it("shows retry UI when loading newsletter fails and reloads on Retry", async () => {
  const state = sampleState();
  const actions = makeActions(state);
  actions.loadNewsletter = vi
    .fn<() => Promise<CmoNewsletterState | null>>()
    .mockRejectedValueOnce(new Error("down"))
    .mockResolvedValueOnce(state);

  const host = await mount(actions);
  expect(host.textContent).toContain("Could not load your newsletter.");

  await act(async () => {
    buttonNamed(host, "Retry").click();
  });
  expect(actions.loadNewsletter).toHaveBeenCalledTimes(2);
  expect(host.textContent).toContain("November product notes");
});

function typeInto(host: HTMLElement, id: string, value: string) {
  const field = host.querySelector<HTMLInputElement>(`#${id}`);
  if (!field) throw new Error(`Missing ${id}`);
  act(() => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )?.set?.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

it("previews and submits the same project-zone time, rejecting clock changes", async () => {
  const state = sampleState({ timeZone: "America/New_York" });
  const actions = makeActions(state);
  const host = await mount(actions);
  act(() => buttonNamed(host, "Schedule").click());
  expect(host.textContent).toContain("Send at (America/New_York)");
  typeInto(host, "nl-sched-iss-1", "2027-03-14T02:30");
  await act(async () => buttonNamed(host, "Confirm schedule").click());
  expect(actions.sendIssue).not.toHaveBeenCalled();
  expect(host.textContent).toContain("skip or repeat");
  typeInto(host, "nl-sched-iss-1", "2027-01-19T09:00");
  expect(host.textContent).toContain("19 Jan 2027, 09:00");
  expect(host.textContent).toContain(
    "12 active subscribers from news@acme.example",
  );
  await act(async () => buttonNamed(host, "Confirm schedule").click());
  expect(actions.sendIssue).toHaveBeenCalledWith("iss-1", {
    revision: 3,
    scheduledAt: new Date("2027-01-19T14:00:00Z"),
    timezone: "America/New_York",
  });
});

it("resets canceled schedules and keeps both editable issues independent", async () => {
  const state = sampleState();
  state.issues.push({ ...state.issues[0], id: "iss-2", subject: "Second" });
  const host = await mount(makeActions(state));
  const first = host.querySelector<HTMLElement>("#issue-iss-1");
  const second = host.querySelector<HTMLElement>("#issue-iss-2");
  if (!first || !second) throw new Error("Missing issues");
  act(() => buttonNamed(first, "Schedule").click());
  typeInto(host, "nl-sched-iss-1", "2027-01-19T09:00");
  act(() => buttonNamed(first, "Cancel").click());
  act(() => buttonNamed(first, "Schedule").click());
  expect(first.querySelector("input")?.value).toBe("");
  typeInto(host, "nl-sched-iss-1", "2027-01-19T09:00");
  act(() => buttonNamed(second, "Schedule").click());
  expect(second.querySelector("input")?.value).toBe("");
  act(() => buttonNamed(first, "Edit").click());
  typeInto(host, "nl-edit-subj-iss-1", "Unsaved");
  act(() => buttonNamed(second, "Edit").click());
  expect(second.querySelector("input")?.value).toBe("Second");
  act(() => buttonNamed(second, "Cancel").click());
  expect(first.querySelector("input")?.value).toBe("Unsaved");
});
