import "server-only";

import {
  type ApproveTaskSpendRequest,
  approveTaskSpendApproval,
  type CoworkerGrant,
  type DenyTaskSpendRequest,
  denyTaskSpendApproval,
  getWorkspaceThirdPartyCoworkerPolicy,
  listWorkspaceCoworkerGrants,
  markTaskViewed,
  type PatchWorkspaceThirdPartyPolicyRequest,
  patchWorkspaceThirdPartyCoworkerPolicy,
  pauseWorkspaceCoworkerGrant,
  type RequestTaskPaymentDisputeRequest,
  requestTaskPaymentClaimDispute,
  resumeWorkspaceCoworkerGrant,
  revokeWorkspaceCoworkerGrant,
  type UpsertCoworkerGrantRequest,
  upsertWorkspaceCoworkerGrant,
  type WorkspaceThirdPartyPolicy,
} from "@sokosumi/core-client";
import { createCoreGeneratedClient } from "@/lib/clients/core.client";
import { executeCoreOperation } from "@/lib/clients/core.request";

export const coworkerGrantService = {
  async listWorkspaceGrants(workspaceId: string): Promise<CoworkerGrant[]> {
    const response = await executeCoreOperation(
      createCoreGeneratedClient,
      (client) =>
        listWorkspaceCoworkerGrants({
          client,
          path: { id: workspaceId },
          cache: "no-store",
        }),
      "Failed to load coworker grants",
    );
    return response.data.grants;
  },

  async upsertWorkspaceGrant(
    workspaceId: string,
    coworkerId: string,
    body: UpsertCoworkerGrantRequest,
  ): Promise<CoworkerGrant> {
    const response = await executeCoreOperation(
      createCoreGeneratedClient,
      (client) =>
        upsertWorkspaceCoworkerGrant({
          client,
          path: { id: workspaceId, coworkerId },
          body,
        }),
      "Failed to save coworker grant",
    );
    return response.data;
  },

  async pauseWorkspaceGrant(
    workspaceId: string,
    coworkerId: string,
  ): Promise<CoworkerGrant> {
    const response = await executeCoreOperation(
      createCoreGeneratedClient,
      (client) =>
        pauseWorkspaceCoworkerGrant({
          client,
          path: { id: workspaceId, coworkerId },
        }),
      "Failed to pause coworker grant",
    );
    return response.data;
  },

  async resumeWorkspaceGrant(
    workspaceId: string,
    coworkerId: string,
  ): Promise<CoworkerGrant> {
    const response = await executeCoreOperation(
      createCoreGeneratedClient,
      (client) =>
        resumeWorkspaceCoworkerGrant({
          client,
          path: { id: workspaceId, coworkerId },
        }),
      "Failed to resume coworker grant",
    );
    return response.data;
  },

  async revokeWorkspaceGrant(
    workspaceId: string,
    coworkerId: string,
  ): Promise<CoworkerGrant> {
    const response = await executeCoreOperation(
      createCoreGeneratedClient,
      (client) =>
        revokeWorkspaceCoworkerGrant({
          client,
          path: { id: workspaceId, coworkerId },
        }),
      "Failed to revoke coworker grant",
    );
    return response.data;
  },

  async getThirdPartyPolicy(
    workspaceId: string,
  ): Promise<WorkspaceThirdPartyPolicy> {
    const response = await executeCoreOperation(
      createCoreGeneratedClient,
      (client) =>
        getWorkspaceThirdPartyCoworkerPolicy({
          client,
          path: { id: workspaceId },
          cache: "no-store",
        }),
      "Failed to load third-party coworker policy",
    );
    return response.data;
  },

  async updateThirdPartyPolicy(
    workspaceId: string,
    body: PatchWorkspaceThirdPartyPolicyRequest,
  ): Promise<WorkspaceThirdPartyPolicy> {
    const response = await executeCoreOperation(
      createCoreGeneratedClient,
      (client) =>
        patchWorkspaceThirdPartyCoworkerPolicy({
          client,
          path: { id: workspaceId },
          body,
        }),
      "Failed to update third-party coworker policy",
    );
    return response.data;
  },

  async approveTaskSpend(
    taskId: string,
    approvalId: string,
    body: ApproveTaskSpendRequest = {},
  ) {
    const response = await executeCoreOperation(
      createCoreGeneratedClient,
      (client) =>
        approveTaskSpendApproval({
          client,
          path: { id: taskId, approvalId },
          body,
        }),
      "Failed to approve task spend",
    );
    return response.data;
  },

  async denyTaskSpend(
    taskId: string,
    approvalId: string,
    body: DenyTaskSpendRequest = {},
  ) {
    const response = await executeCoreOperation(
      createCoreGeneratedClient,
      (client) =>
        denyTaskSpendApproval({
          client,
          path: { id: taskId, approvalId },
          body,
        }),
      "Failed to deny task spend",
    );
    return response.data;
  },

  async recordTaskViewed(taskId: string) {
    const response = await executeCoreOperation(
      createCoreGeneratedClient,
      (client) =>
        markTaskViewed({
          client,
          path: { id: taskId },
        }),
      "Failed to record task view",
    );
    return response.data;
  },

  async requestTaskPaymentDispute(
    taskId: string,
    claimId: string,
    body: RequestTaskPaymentDisputeRequest = {},
  ) {
    const response = await executeCoreOperation(
      createCoreGeneratedClient,
      (client) =>
        requestTaskPaymentClaimDispute({
          client,
          path: { id: taskId, claimId },
          body,
        }),
      "Failed to request payment dispute",
    );
    return response.data;
  },
};
