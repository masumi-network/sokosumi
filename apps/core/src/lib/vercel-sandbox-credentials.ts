import { getEnv } from "@/config/env";

export interface SandboxCredentials {
  token: string;
  teamId: string;
  projectId: string;
}

/**
 * On Vercel the function's OIDC token authorizes sandbox calls; outside it
 * (local development) all three must be supplied explicitly.
 */
export function sandboxCredentials():
  | SandboxCredentials
  | Record<never, never> {
  const env = getEnv();
  return env.VERCEL_SANDBOX_TOKEN &&
    env.VERCEL_SANDBOX_TEAM_ID &&
    env.VERCEL_SANDBOX_PROJECT_ID
    ? {
        token: env.VERCEL_SANDBOX_TOKEN,
        teamId: env.VERCEL_SANDBOX_TEAM_ID,
        projectId: env.VERCEL_SANDBOX_PROJECT_ID,
      }
    : {};
}
