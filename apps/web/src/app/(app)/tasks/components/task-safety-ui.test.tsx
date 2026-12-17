import {
  CoworkerSpendPolicy,
  TaskPaymentClaimDisputeStatus,
  TaskSpendApprovalRail,
  TaskSpendApprovalReason,
  TaskSpendApprovalStatus,
  VendorTrustTier,
} from "@sokosumi/core-client";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import messages from "../../../../../messages/en.json";
import { TaskCoworkerSafetyPreview } from "./task-coworker-safety-preview";
import { TaskPaymentDisputeStrip } from "./task-payment-dispute-strip";
import { TaskSpendApprovalBar } from "./task-spend-approval-bar";

const {
  routerRefreshMock,
  approveActionMock,
  denyActionMock,
  disputeActionMock,
  toastSuccessMock,
  toastErrorMock,
} = vi.hoisted(() => ({
  routerRefreshMock: vi.fn(),
  approveActionMock: vi.fn(),
  denyActionMock: vi.fn(),
  disputeActionMock: vi.fn(),
  toastSuccessMock: vi.fn(),
  toastErrorMock: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: routerRefreshMock }),
}));

vi.mock("sonner", () => ({
  toast: {
    success: toastSuccessMock,
    error: toastErrorMock,
  },
}));

vi.mock("@/lib/actions/coworker-grants/action", () => ({
  approveTaskSpendApprovalAction: approveActionMock,
  denyTaskSpendApprovalAction: denyActionMock,
  requestTaskPaymentClaimDisputeAction: disputeActionMock,
}));

function renderWithIntl(ui: ReactNode) {
  return render(
    <NextIntlClientProvider locale="en" messages={messages}>
      {ui}
    </NextIntlClientProvider>,
  );
}

describe("Task credit safety UI components", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // happy-dom lacks native HTMLDialogElement.showModal/close in some builds
    if (!HTMLDialogElement.prototype.showModal) {
      HTMLDialogElement.prototype.showModal = function showModal() {
        this.setAttribute("open", "");
      };
    }
    if (!HTMLDialogElement.prototype.close) {
      HTMLDialogElement.prototype.close = function close() {
        this.removeAttribute("open");
      };
    }
  });

  it("TaskSpendApprovalBar approves once, auto-approves within suggested cap, raises daily cap, and denies", async () => {
    approveActionMock.mockResolvedValue({ ok: true });
    denyActionMock.mockResolvedValue({ ok: true });

    const baseApproval = {
      id: "apr_1",
      taskId: "tsk_1",
      coworkerId: "cow_1",
      coworkerName: "Research Bot",
      workspaceId: "ws_1",
      network: "mainnet",
      rail: TaskSpendApprovalRail.MASUMI_PAYMENT,
      agentId: "agent_1",
      agentName: "Deep Analyst",
      quotedCredits: 12,
      reason: TaskSpendApprovalReason.APPROVE_EACH,
      overageCredits: null,
      status: TaskSpendApprovalStatus.PENDING,
      approvedAt: null,
      consumedAt: null,
      suggestedTaskMaxCredits: 10,
      currentDailyMaxCredits: 20,
      expiresAt: new Date("2026-12-20T00:00:00.000Z"),
      createdAt: new Date("2026-12-17T00:00:00.000Z"),
    };

    const { unmount } = renderWithIntl(
      <TaskSpendApprovalBar
        taskId="tsk_1"
        approval={baseApproval}
        canApprove
        canRaiseDailyCap
      />,
    );

    expect(
      screen.getByText(
        "Research Bot wants to spend 12 credits on Deep Analyst · Masumi 7-day escrow",
      ),
    ).toBeVisible();

    fireEvent.click(screen.getByRole("button", { name: "Approve 12 credits" }));
    await waitFor(() => {
      expect(approveActionMock).toHaveBeenCalledWith({
        taskId: "tsk_1",
        approvalId: "apr_1",
        mode: "once",
      });
    });
    expect(routerRefreshMock).toHaveBeenCalled();
    unmount();

    // Auto-approve uses max(suggestedTaskMaxCredits, ceil(quotedCredits * 1.25)) = 15
    const { unmount: unmountAuto } = renderWithIntl(
      <TaskSpendApprovalBar
        taskId="tsk_1"
        approval={baseApproval}
        canApprove
        canRaiseDailyCap
      />,
    );
    fireEvent.click(
      screen.getByRole("button", {
        name: "Approve and auto-spend up to 15 cr on this Task",
      }),
    );
    await waitFor(() => {
      expect(approveActionMock).toHaveBeenCalledWith({
        taskId: "tsk_1",
        approvalId: "apr_1",
        mode: "auto_approve_task",
        newTaskMaxCredits: 15,
      });
    });
    unmountAuto();

    // Raise daily cap rejects values <= existingDailyCap (20), accepts higher (40)
    const { unmount: unmountRaise } = renderWithIntl(
      <TaskSpendApprovalBar
        taskId="tsk_1"
        approval={baseApproval}
        canApprove
        canRaiseDailyCap
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Raise daily cap…" }));
    const capInput = screen.getByLabelText("Daily cap (credits)");
    expect(capInput).toHaveAttribute("min", "20.01");
    fireEvent.change(capInput, { target: { value: "20" } });
    fireEvent.submit(capInput.closest("form") as HTMLFormElement);
    expect(toastErrorMock).toHaveBeenCalledWith(
      "Enter a positive credit amount.",
    );
    expect(approveActionMock).not.toHaveBeenCalledWith(
      expect.objectContaining({ mode: "raise_grant_cap" }),
    );

    fireEvent.change(capInput, { target: { value: "40" } });
    fireEvent.click(
      screen.getByRole("button", { name: "Raise cap and approve" }),
    );
    await waitFor(() => {
      expect(approveActionMock).toHaveBeenCalledWith({
        taskId: "tsk_1",
        approvalId: "apr_1",
        mode: "raise_grant_cap",
        newDailyMaxCredits: 40,
      });
    });
    unmountRaise();

    // Non-admin on CAP_EXCEEDED: read-only approve hint + Deny-only action
    renderWithIntl(
      <TaskSpendApprovalBar
        taskId="tsk_1"
        approval={{
          ...baseApproval,
          reason: TaskSpendApprovalReason.CAP_EXCEEDED,
          overageCredits: 5,
        }}
        canApprove={false}
        canDeny
        canRaiseDailyCap={false}
      />,
    );
    expect(screen.getByText("5 credits above the current cap")).toBeVisible();
    expect(
      screen.queryByRole("button", { name: "Approve 12 credits" }),
    ).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Deny" }));
    await waitFor(() => {
      expect(denyActionMock).toHaveBeenCalledWith({
        taskId: "tsk_1",
        approvalId: "apr_1",
      });
    });
  });

  it("TaskPaymentDisputeStrip submits a Masumi dispute with optional coworker pause", async () => {
    disputeActionMock.mockResolvedValue({ ok: true });

    renderWithIntl(
      <TaskPaymentDisputeStrip
        taskId="tsk_1"
        coworkerName="Research Bot"
        canDispute
        canPauseCoworker
        claims={[
          {
            claimId: "clm_1",
            taskEventId: "evt_1",
            agentId: "agent_1",
            agentName: "Deep Analyst",
            credits: 12,
            unlockTime: null,
            disputeStatus: TaskPaymentClaimDisputeStatus.OPEN_WINDOW,
            canRequestDispute: true,
            disputeRequestedAt: null,
            disputeReason: null,
            createdAt: new Date("2026-12-16T00:00:00.000Z"),
          },
          {
            claimId: "clm_2",
            taskEventId: "evt_2",
            agentId: "agent_2",
            agentName: "Summarizer",
            credits: 4,
            unlockTime: null,
            disputeStatus: TaskPaymentClaimDisputeStatus.DISPUTED_REFUNDED,
            canRequestDispute: false,
            disputeRequestedAt: null,
            disputeReason: null,
            createdAt: new Date("2026-12-15T00:00:00.000Z"),
          },
        ]}
      />,
    );

    expect(
      screen.getByText(
        "4 credits paid to Summarizer · Refunded via Masumi dispute",
      ),
    ).toBeVisible();

    fireEvent.click(screen.getByRole("button", { name: "Request dispute" }));
    fireEvent.change(screen.getByLabelText("Reason (optional)"), {
      target: { value: "Output was empty" },
    });
    fireEvent.click(
      screen.getByLabelText(
        "Also pause Research Bot from spending in this workspace",
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: "Submit dispute" }));

    await waitFor(() => {
      expect(disputeActionMock).toHaveBeenCalledWith({
        taskId: "tsk_1",
        claimId: "clm_1",
        reason: "Output was empty",
        pauseCoworker: true,
      });
    });
    expect(
      screen.getByText(
        "12 credits paid to Deep Analyst · Dispute requested (refund pending settlement)",
      ),
    ).toBeVisible();
  });

  it("TaskCoworkerSafetyPreview gates auto-approve on a positive Task cap and hides for first-party coworkers", () => {
    const setMaxCreditsInput = vi.fn();
    const setAutoApproveSpendWithinCap = vi.fn();
    const option = {
      id: "cow_1",
      slug: "research-bot",
      name: "Research Bot",
      description: null,
      image: null,
      vendor: {
        id: "v_1",
        name: "Acme AI",
        slug: "acme-ai",
        trustTier: VendorTrustTier.THIRD_PARTY,
      },
      workspaceGrant: {
        status: "GRANTED",
        pausedAt: null,
        spendPolicy: CoworkerSpendPolicy.APPROVE_EACH,
      },
    } as never;

    const resolveSubmitFields = vi.fn(() => ({
      maxCredits: null,
      autoApproveSpendWithinCap: false,
    }));

    const { rerender, container } = renderWithIntl(
      <TaskCoworkerSafetyPreview
        option={option}
        budget={{
          isThirdPartyCoworker: true,
          maxCreditsInput: "",
          setMaxCreditsInput,
          autoApproveSpendWithinCap: false,
          setAutoApproveSpendWithinCap,
          suggestedCapCredits: 15,
          resolveSubmitFields,
        }}
      />,
    );

    expect(screen.getByText("Third-party coworker · Acme AI")).toBeVisible();
    expect(screen.getByText("Approve each spend")).toBeVisible();
    expect(screen.getByText("Suggested (+25%): 15 cr")).toBeVisible();
    const autoCheckbox = screen.getByRole("checkbox", {
      name: "Auto-approve charges within this Task cap",
    });
    expect(autoCheckbox).toBeDisabled();

    rerender(
      <NextIntlClientProvider locale="en" messages={messages}>
        <TaskCoworkerSafetyPreview
          option={option}
          budget={{
            isThirdPartyCoworker: true,
            maxCreditsInput: "15",
            setMaxCreditsInput,
            autoApproveSpendWithinCap: false,
            setAutoApproveSpendWithinCap,
            suggestedCapCredits: 15,
            resolveSubmitFields,
          }}
        />
      </NextIntlClientProvider>,
    );
    expect(autoCheckbox).toBeEnabled();
    fireEvent.click(autoCheckbox);
    expect(setAutoApproveSpendWithinCap).toHaveBeenCalledWith(true);

    rerender(
      <NextIntlClientProvider locale="en" messages={messages}>
        <TaskCoworkerSafetyPreview
          option={option}
          budget={{
            isThirdPartyCoworker: false,
            maxCreditsInput: "",
            setMaxCreditsInput,
            autoApproveSpendWithinCap: false,
            setAutoApproveSpendWithinCap,
            suggestedCapCredits: null,
            resolveSubmitFields,
          }}
        />
      </NextIntlClientProvider>,
    );
    expect(container).toBeEmptyDOMElement();
  });
});
