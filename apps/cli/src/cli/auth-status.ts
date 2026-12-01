import {
  type AuthEnvironment,
  envBearerCredential,
  getAuthManager,
} from "../auth/auth-manager.js";
import {
  type AuthBootstrapManager,
  resolveInitialAuth,
} from "../auth/bootstrap.js";
import {
  type CliTargetConfig,
  resolveCliConfig,
  resolveTargetScope,
  sanitizeApiUrl,
} from "../auth/config.js";
import type { CommandOutput } from "./commands/command-helpers.js";

interface AuthStatusResult {
  authenticated: boolean;
  authMethod: "oauth" | "api-key" | null;
  apiKeyAvailable: boolean;
  target: CliTargetConfig["target"];
  apiUrl: string;
  expiresAt: string | null;
}

export async function runAuthStatus({
  env = process.env,
  config,
  authManager,
  stdout = process.stdout,
  json = false,
  targetExplicit = false,
  cliVersion,
}: {
  env?: AuthEnvironment;
  config?: CliTargetConfig;
  authManager?: AuthBootstrapManager;
  stdout?: CommandOutput;
  json?: boolean;
  targetExplicit?: boolean;
  /** `sokosumi status`: adds the CLI version, and a sign-in hint when signed out. */
  cliVersion?: string;
} = {}): Promise<AuthStatusResult> {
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
  const auth = await resolveInitialAuth({
    authManager: manager,
    config: resolvedConfig,
    environment: env,
    targetExplicit,
  });
  const result: AuthStatusResult = {
    authenticated: auth.authenticated,
    authMethod: auth.authMethod,
    apiKeyAvailable: Boolean(
      String(env.SOKOSUMI_API_KEY || "").trim() ||
        (!envBearerCredential(env) && manager.getApiKeyCredentials()?.apiKey),
    ),
    target: resolvedConfig.target,
    apiUrl: sanitizeApiUrl(resolvedConfig.apiUrl),
    expiresAt: auth.expiresAt,
  };
  if (json) {
    stdout.write(
      `${JSON.stringify(cliVersion ? { version: cliVersion, ...result } : result)}\n`,
    );
  } else {
    if (cliVersion) stdout.write(`Sokosumi CLI ${cliVersion}\n`);
    stdout.write(
      `Authenticated: ${result.authenticated ? "yes" : "no"}\nMethod: ${result.authMethod || "none"}\nTarget: ${result.target}\nAPI URL: ${result.apiUrl}\nExpires: ${result.expiresAt || "unknown"}\n`,
    );
    if (cliVersion && !result.authenticated)
      stdout.write("Sign in with sokosumi auth login.\n");
  }
  return result;
}
