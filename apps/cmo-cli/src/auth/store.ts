import { chmod, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export const DEFAULT_CMO_MCP_URL = "https://api.sokosumi.com/mcp/cmo";

export interface CmoAuthRecord {
  accessToken: string;
  refreshToken?: string;
  tokenType?: "oauth" | "agent_token";
  expiresAt?: string;
  clientId?: string;
  tokenEndpoint?: string;
  mcpUrl: string;
}

export interface CmoConfig {
  mcpUrl: string;
  activeProjectId?: string;
  activeBusinessName?: string;
  auth?: CmoAuthRecord;
}

export interface CmoConfigStoreOptions {
  configPath?: string;
  env?: NodeJS.ProcessEnv;
}

export function defaultCmoConfigPath(
  env: NodeJS.ProcessEnv = process.env,
): string {
  const override = env.CMO_CONFIG_PATH?.trim();
  if (override) return override;
  const home = env.HOME?.trim() || homedir();
  return join(home, ".cmo", "config.json");
}

export function resolveMcpUrl(
  config: Partial<CmoConfig> | null,
  override?: string,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const raw =
    override?.trim() ||
    env.CMO_MCP_URL?.trim() ||
    config?.mcpUrl?.trim() ||
    DEFAULT_CMO_MCP_URL;
  return raw.replace(/\/+$/, "");
}

export function resolveAccessToken(
  config: Partial<CmoConfig> | null,
  override?: string,
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  const token =
    override?.trim() ||
    env.CMO_TOKEN?.trim() ||
    config?.auth?.accessToken?.trim() ||
    "";
  return token.length > 0 ? token : null;
}

export function isTokenExpiringSoon(
  auth: CmoAuthRecord | undefined,
  nowMs = Date.now(),
  skewMs = 60_000,
): boolean {
  if (!auth?.expiresAt) return false;
  const parsed = Date.parse(auth.expiresAt);
  if (!Number.isFinite(parsed)) return false;
  return parsed - nowMs <= skewMs;
}

export async function loadCmoConfig(
  options: CmoConfigStoreOptions = {},
): Promise<CmoConfig> {
  const configPath = options.configPath ?? defaultCmoConfigPath(options.env);
  try {
    const raw = await readFile(configPath, "utf8");
    const parsed = JSON.parse(raw) as Partial<CmoConfig>;
    return {
      mcpUrl: resolveMcpUrl(parsed, undefined, options.env),
      ...(parsed.activeProjectId
        ? { activeProjectId: parsed.activeProjectId }
        : {}),
      ...(parsed.activeBusinessName
        ? { activeBusinessName: parsed.activeBusinessName }
        : {}),
      ...(parsed.auth?.accessToken ? { auth: parsed.auth } : {}),
    };
  } catch {
    return {
      mcpUrl: resolveMcpUrl(null, undefined, options.env),
    };
  }
}

export async function saveCmoConfig(
  config: CmoConfig,
  options: CmoConfigStoreOptions = {},
): Promise<string> {
  const configPath = options.configPath ?? defaultCmoConfigPath(options.env);
  await mkdir(dirname(configPath), { recursive: true, mode: 0o700 });
  const body = `${JSON.stringify(config, null, 2)}\n`;
  await writeFile(configPath, body, { encoding: "utf8", mode: 0o600 });
  await chmod(configPath, 0o600).catch(() => undefined);
  return configPath;
}

export async function clearCmoAuth(
  options: CmoConfigStoreOptions = {},
): Promise<void> {
  const config = await loadCmoConfig(options);
  const { auth: _removed, ...rest } = config;
  if (!rest.activeProjectId && rest.mcpUrl === DEFAULT_CMO_MCP_URL) {
    const configPath = options.configPath ?? defaultCmoConfigPath(options.env);
    await rm(configPath, { force: true });
    return;
  }
  await saveCmoConfig(rest, options);
}
