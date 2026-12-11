import "server-only";

import type {
  Member,
  MemberRecord,
  MemberWithOrganization,
  Organization,
  UserWorkspaces,
} from "@sokosumi/core-client";
import { cacheLife } from "next/cache";
import { cache } from "react";
import { getSession } from "@/lib/auth/auth.server";
import { CoreApiRequestError, coreClient } from "@/lib/clients/core.client";
import { shareRequestWorkspaces } from "@/lib/network/request-network.server";
import {
  type WorkspaceAccess,
  workspaceAccessFrom,
} from "@/lib/workspace-gate";

/**
 * The signed-in reader's Workspaces, for the app frame and the private caches
 * its pages read through: one Core read per request for every caller of it,
 * inside a cache or out. React's per-request cache does not reach into a
 * `"use cache"` scope. Not for Server Actions: a render after the action
 * would see the Workspaces from before it.
 */
async function readRenderWorkspaces(): Promise<UserWorkspaces> {
  "use cache: private";
  // Shares one read per request; `Infinity` keeps the route's client stale
  // time where the page's own caches set it.
  cacheLife({ stale: Infinity });
  return (await coreClient.getMyWorkspaces()).data;
}

/**
 * Service for user-related operations.
 */
export const userService = (() => {
  /**
   * Retrieves the active organization ID for the currently authenticated user.
   *
   * - Returns the organization ID if the user has an active organization in their session.
   * - Returns null or undefined if there is no active organization or no session.
   *
   * @returns {Promise<string | null>} The active organization ID, or null if not set.
   */
  async function getActiveOrganizationId(): Promise<string | null> {
    const session = await getSession();
    if (!session) {
      return null;
    }
    return session.session.activeOrganizationId ?? null;
  }

  /**
   * Retrieves the active organization (from Core) for the currently
   * authenticated user. Deduplicated per request via React cache() because it
   * runs in the root layout (and other Server Components) on every render.
   *
   * Returns null when no active organization is set, when Core does not know
   * the organization (404), or when the caller is no longer a member of it
   * (403, e.g. a stale `activeOrganizationId` after a revoked membership).
   */
  const getActiveOrganization = cache(
    async (): Promise<Organization | null> => {
      const activeOrganizationId = await getActiveOrganizationId();
      if (!activeOrganizationId) {
        return null;
      }

      try {
        // coreClient.getOrganizationById already maps Core 404 -> null.
        const response =
          await coreClient.getOrganizationById(activeOrganizationId);
        return response?.data ?? null;
      } catch (error) {
        if (error instanceof CoreApiRequestError && error.status === 403) {
          return null;
        }
        throw error;
      }
    },
  );

  /**
   * Retrieves all organization memberships for the currently authenticated user.
   * Deduplicated per request via React cache() when used in Server Components
   * (e.g. ProfileSwitch and account menus on every page).
   *
   * @returns A promise that resolves to an array of MemberWithOrganization objects for the current user.
   */
  const getMyMembersWithOrganizations = cache(
    async (): Promise<MemberWithOrganization[]> => {
      const session = await getSession();
      if (!session) {
        return [];
      }
      const response = await coreClient.getMyMembersWithOrganizations();
      return response.data;
    },
  );

  /**
   * Retrieves the membership record for the currently authenticated user in a specific organization.
   *
   * - Fetches the current session and extracts the user ID.
   * - Queries the database for a member record that matches the user ID and organization ID.
   *
   * @param organizationId - The ID of the organization to check for membership.
   * @returns A promise that resolves to the Member record if found, or null if not found.
   */
  async function getMyMemberInOrganization(
    organizationId: string,
  ): Promise<MemberRecord | null> {
    const session = await getSession();
    if (!session) {
      return null;
    }
    const response = await coreClient.getMyMemberInOrganization(organizationId);
    return response?.data ?? null;
  }

  const getOrganizationMembers = cache(
    async (organizationId: string): Promise<Member[]> => {
      const session = await getSession();
      if (!session) {
        return [];
      }
      const response = await coreClient.getOrganizationMembers(organizationId);
      return response.data;
    },
  );

  /**
   * The current user's workspaces from Core (ADR 0051), for the gate and the
   * workspace switcher. Deduplicated per request via React cache().
   */
  const getMyWorkspaces = cache(async (): Promise<UserWorkspaces | null> => {
    // Core authenticates this read from the cookie itself, so it runs next to
    // the session read instead of one round trip after it. It settles here,
    // so its failure (a 401 redirect included) only counts with a session.
    const workspacesRead = coreClient.getMyWorkspaces().then(
      (response) => ({ data: response.data }),
      (error: unknown) => ({ error }),
    );
    const session = await getSession();
    if (!session) {
      return null;
    }
    const read = await workspacesRead;
    if ("error" in read) {
      throw read.error;
    }
    return read.data;
  });

  /**
   * Current-user workspace access, derived from {@link getMyWorkspaces}.
   * Sole access decision for the workspace gate (not `onboardingCompleted`).
   */
  async function getWorkspaceAccess(): Promise<WorkspaceAccess | null> {
    const workspaces = await getMyWorkspaces();
    return workspaces ? workspaceAccessFrom(workspaces) : null;
  }

  return {
    getActiveOrganizationId,
    getActiveOrganization,
    getMyMembersWithOrganizations,
    getMyMemberInOrganization,
    getOrganizationMembers,
    getMyWorkspaces: () => shareRequestWorkspaces(getMyWorkspaces()),
    getRenderWorkspaces: () => shareRequestWorkspaces(readRenderWorkspaces()),
    getWorkspaceAccess,
  };
})();
