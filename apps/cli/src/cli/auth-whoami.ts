import type { UserIdentity } from "../api/models/user-identity.js";
import { fetchUserIdentity } from "../api/services/user-identity-service.js";
import { type CliTargetConfig, sanitizeApiUrl } from "../auth/config.js";
import {
  type CommandContext,
  writeJson,
  writeText,
} from "./commands/command-helpers.js";
import type { CliUpdate } from "./commands/update.js";

export interface AuthWhoamiResult {
  user: UserIdentity;
  target: CliTargetConfig["target"];
  apiUrl: string;
  cliUpdate?: CliUpdate;
}

export async function runAuthWhoami({
  client,
  config,
  stdout,
  json = false,
  signal,
  cliUpdate,
}: CommandContext & {
  config: CliTargetConfig;
  /** Started before the identity call so the version check runs alongside it. */
  cliUpdate?: Promise<CliUpdate | null>;
}): Promise<AuthWhoamiResult> {
  const user = await fetchUserIdentity(client, signal);
  const update = await cliUpdate;
  const result: AuthWhoamiResult = {
    user,
    target: config.target,
    apiUrl: sanitizeApiUrl(config.apiUrl),
    ...(update ? { cliUpdate: update } : {}),
  };
  if (json) writeJson(stdout, result);
  else {
    writeText(stdout, [
      `Signed in as: ${user.email}`,
      `User ID: ${user.id}`,
      `Platform role: ${user.platformRole}`,
      `Target: ${result.target}`,
      `API URL: ${result.apiUrl}`,
    ]);
  }
  return result;
}
