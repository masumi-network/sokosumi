"use server";

import { getUsersById } from "@sokosumi/core-client";
import { createClient } from "@sokosumi/core-client/client";
import { err, ok } from "neverthrow";

import {
  type ActionResultDto,
  toActionResult,
} from "@/lib/actions/action-result";
import type { ActionError } from "@/lib/actions/errors/action-error";
import { CommonErrorCode } from "@/lib/actions/errors/error-codes/common";
import { getServerCoreApiBaseUrl } from "@/lib/clients/utils/core-api-base-url";
import {
  type AuthenticatedRequest,
  withSession,
} from "@/middleware/auth-middleware";

export interface ApiKeyIdentity {
  name: string;
  email: string;
}

interface TestApiKeyRequest extends AuthenticatedRequest {
  apiKey: string;
}

/**
 * Asks Core who a new personal API key acts as, the same call a developer's
 * `curl` makes: the key is the only credential, no session cookie goes along.
 */
export const testApiKeyAction = withSession<
  TestApiKeyRequest,
  ActionResultDto<ApiKeyIdentity, ActionError>
>(async ({ apiKey }) => {
  try {
    const { data, response } = await getUsersById({
      client: createClient({
        baseUrl: getServerCoreApiBaseUrl(),
        headers: { authorization: `Bearer ${apiKey.trim()}` },
      }),
      path: { id: "me" },
    });
    if (data) {
      return toActionResult(
        ok({ name: data.data.name, email: data.data.email }),
      );
    }
    // No response means Core was never reached (the client does not throw).
    // Only 401/403 say the key itself was refused; any other status is Core's.
    const status = response?.status;
    return toActionResult(
      err({
        code:
          status === 401 || status === 403
            ? CommonErrorCode.UNAUTHORIZED
            : CommonErrorCode.INTERNAL_SERVER_ERROR,
        status,
      }),
    );
  } catch {
    return toActionResult(err({ code: CommonErrorCode.INTERNAL_SERVER_ERROR }));
  }
});
