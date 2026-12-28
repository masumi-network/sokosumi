import {
  type AuthEnvironment,
  type AuthManager,
  getAuthManager,
} from "../auth/auth-manager.js";
import {
  type CliTargetConfig,
  resolveCliConfig,
  resolveTargetScope,
} from "../auth/config.js";
import { revokeToken } from "../auth/oauth.js";
import type { CommandOutput } from "./commands/command-helpers.js";

type AuthLogoutManager = Pick<AuthManager, "getCredentials" | "logout">;

const REVOKE_TIMEOUT_MS = 10_000;

export const REVOKE_FAILED_MESSAGE =
  "Signed out on this device, but the server did not confirm that the session ended. Revoke the CLI under authorized apps in Sokosumi.";

/**
 * Clears the stored credentials, then ends the OAuth session on the server.
 * Returns false when the server did not confirm that.
 */
export async function signOut({
  authManager,
  config,
  fetchImpl,
}: {
  authManager: AuthLogoutManager;
  config: CliTargetConfig;
  fetchImpl?: typeof fetch;
}): Promise<boolean> {
  let stored: ReturnType<AuthLogoutManager["getCredentials"]>;
  try {
    stored = authManager.getCredentials();
  } catch {
    // An unreadable vault entry must still be cleared.
    authManager.logout();
    return false;
  }
  // Local first, so an interrupted request leaves nothing behind.
  authManager.logout();
  if (!stored) return true;
  try {
    await revokeToken({
      authBaseUrl: config.authBaseUrl,
      clientId: stored.clientId || config.clientId,
      clientSecret: config.clientSecret,
      token: stored.refreshToken || stored.authToken,
      tokenTypeHint: stored.refreshToken ? "refresh_token" : "access_token",
      fetchImpl,
      signal: AbortSignal.timeout(REVOKE_TIMEOUT_MS),
    });
    return true;
  } catch {
    return false;
  }
}

interface AuthLogoutResult {
  authenticated: false;
}
export async function runAuthLogout({
  env = process.env,
  config,
  authManager,
  stdout = process.stdout,
  stderr = process.stderr,
  fetchImpl,
  json = false,
}: {
  env?: AuthEnvironment;
  config?: CliTargetConfig;
  authManager?: AuthLogoutManager;
  stdout?: CommandOutput;
  stderr?: CommandOutput;
  fetchImpl?: typeof fetch;
  json?: boolean;
} = {}): Promise<AuthLogoutResult> {
  const resolvedConfig = config || resolveCliConfig({ env });
  const manager =
    authManager ||
    getAuthManager({
      targetScope: resolveTargetScope(
        resolvedConfig.target,
        resolvedConfig.apiUrl,
      ),
      clientId: resolvedConfig.clientId,
      environment: env,
    });
  const revoked = await signOut({
    authManager: manager,
    config: resolvedConfig,
    fetchImpl,
  });
  if (!revoked) stderr.write(`${REVOKE_FAILED_MESSAGE}\n`);
  const result: AuthLogoutResult = { authenticated: false };
  if (json) {
    stdout.write(`${JSON.stringify(result)}\n`);
  } else {
    stdout.write("Signed out.\n");
  }
  return result;
}
