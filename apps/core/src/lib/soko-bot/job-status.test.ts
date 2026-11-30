import type { JobPurchase, OnChainJobStatus } from "@sokosumi/database";
import { describe, expect, it } from "vitest";
import { sokoBotJobStatus } from "./job-status";

type JobStatusInput = Parameters<typeof sokoBotJobStatus>[0];

const NOW = new Date();
const awaitingInput = (input: { id: string } | null) => ({
  status: "AWAITING_INPUT" as const,
  input,
  inputSchema: '{"input_data":[]}',
  createdAt: NOW,
});

function job(overrides: Partial<JobStatusInput>): JobStatusInput {
  return {
    projectId: null,
    jobType: "PAID",
    refundedTransactionId: null,
    createdAt: NOW,
    payByTime: null,
    submitResultTime: null,
    externalDisputeUnlockTime: null,
    purchase: null,
    events: [awaitingInput(null)],
    ...overrides,
  };
}

const purchase = (onChainStatus: OnChainJobStatus): JobPurchase => ({
  id: "purchase-1",
  createdAt: NOW,
  updatedAt: NOW,
  externalId: "ext-1",
  jobId: "job-1",
  onChainStatus,
  onChainTransactionHash: null,
  onChainTransactionStatus: null,
  resultHash: null,
  nextAction: "NONE",
  nextActionErrorType: null,
  nextActionErrorNote: null,
  errorNote: null,
  errorNoteKey: null,
});

describe("sokoBotJobStatus", () => {
  it("asks for input only while input is required", () => {
    expect(
      sokoBotJobStatus(job({ purchase: purchase("FUNDS_LOCKED") })),
    ).toEqual({ status: "input_required", inputSchema: '{"input_data":[]}' });
  });

  it("never asks for input on a refunded Job", () => {
    expect(
      sokoBotJobStatus(job({ purchase: purchase("REFUND_WITHDRAWN") })),
    ).toEqual({ status: "refund_resolved", inputSchema: null });
  });

  it("never asks for input when the payment failed", () => {
    expect(
      sokoBotJobStatus(job({ payByTime: new Date(Date.now() - 86_400_000) })),
    ).toEqual({ status: "payment_failed", inputSchema: null });
  });

  it("never asks again for input already given on a free Job", () => {
    expect(
      sokoBotJobStatus(
        job({ jobType: "FREE", events: [awaitingInput({ id: "input-1" })] }),
      ),
    ).toEqual({ status: "processing", inputSchema: null });
  });
});
