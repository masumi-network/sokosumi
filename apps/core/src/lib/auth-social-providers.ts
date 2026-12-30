import { z } from "@hono/zod-openapi";
import * as Sentry from "@sentry/node";
import { isFirstAndLastNameWithinLimit } from "@sokosumi/utils";
import type { BetterAuthOptions } from "better-auth/minimal";
import type {
  GenericOAuthConfig,
  GenericOAuthUserInfo,
} from "better-auth/plugins";
import pTimeout from "p-timeout";
import { getEnv } from "@/config/env";
import { uploadProfileImage } from "@/lib/blob";
import { recordCoreError } from "@/lib/evlog";
import {
  CLAUDE_PROVIDER_ID,
  MICROSOFT_PROVIDER_ID,
  rememberClaudeProfile,
} from "./auth-x-identity";

const env = getEnv();

// Every address from a trusted provider counts as proven. Microsoft proves
// some addresses only (`isMicrosoftEmailProven`), so it is not one.
const TRUSTED_SOCIAL_PROVIDER_IDS = ["google"] as const;

/** The providers a person can sign in or sign up with, besides email. */
export const SOCIAL_PROVIDER_IDS = [
  ...TRUSTED_SOCIAL_PROVIDER_IDS,
  MICROSOFT_PROVIDER_ID,
  "twitter",
  CLAUDE_PROVIDER_ID,
] as const;
export type SocialProviderId = (typeof SOCIAL_PROVIDER_IDS)[number];

export function isSocialProviderId(
  value: string | undefined,
): value is SocialProviderId {
  return SOCIAL_PROVIDER_IDS.some((provider) => provider === value);
}

export function isTrustedSocialProviderId(value: string): boolean {
  return TRUSTED_SOCIAL_PROVIDER_IDS.some((provider) => provider === value);
}

export function getTwitterProviderOptions({
  X_CLIENT_ID: clientId,
  X_CLIENT_SECRET: clientSecret,
}: {
  X_CLIENT_ID?: string | undefined;
  X_CLIENT_SECRET?: string | undefined;
}) {
  if (!clientId || !clientSecret) return undefined;
  return {
    clientId,
    clientSecret,
    disableDefaultScope: true,
    // X requires tweet.read on GET /2/users/me even for identity lookups.
    scope: ["users.read", "tweet.read", "users.email"],
    disableIdTokenSignIn: true,
    overrideUserInfoOnSignIn: false,
    mapProfileToUser: ({ data }) =>
      mapProfileNameAndImage({
        name: data.name,
        picture: data.profile_image_url,
      }),
  } satisfies NonNullable<BetterAuthOptions["socialProviders"]>["twitter"];
}

const CLAUDE_DISCOVERY_URL =
  "https://identity.anthropic.com/users/.well-known/openid-configuration";

/**
 * Claude's OIDC provider, through Better Auth's generic OAuth plugin, which
 * registers it as a social provider: sign-in is `/sign-in/social`, the
 * callback `/auth/callback/claude`. Off unless both credentials are set.
 * Never trusted for linking (see `accountOptions`): an address Claude does
 * not confirm is proven with the email code (ADR 0091, ADR 0097).
 */
export function getClaudeProviderConfig({
  CLAUDE_SIGN_IN_CLIENT_ID: clientId,
  CLAUDE_SIGN_IN_CLIENT_SECRET: clientSecret,
}: {
  CLAUDE_SIGN_IN_CLIENT_ID?: string | undefined;
  CLAUDE_SIGN_IN_CLIENT_SECRET?: string | undefined;
}): GenericOAuthConfig | undefined {
  if (!clientId || !clientSecret) return undefined;
  return {
    providerId: CLAUDE_PROVIDER_ID,
    name: "Claude",
    discoveryUrl: CLAUDE_DISCOVERY_URL,
    clientId,
    clientSecret,
    // Claude's token endpoint takes the secret in the body, never Basic.
    tokenEndpointAuth: { method: "client_secret_post" },
    pkce: true,
    // Never `offline_access`: a sign-in that asks for it can end the
    // person's refresh token at another product. The identity hooks drop
    // any scopes a caller adds.
    scopes: ["openid", "email", "profile"],
    requireIdTokenVerification: true,
    overrideUserInfo: false,
    mapProfileToUser: mapClaudeProfileToUser,
  };
}

/**
 * Claude's ID token carries `sub`, `email`, `email_verified` (true or
 * absent, never false) and `name` (absent when the account has none). An
 * absent `email_verified` is unverified. A missing name becomes the part of
 * the address before the `@`; a two-word name prefills first and last name.
 * A one-word name leaves the last name to onboarding, as Google's does.
 * It also records Claude's identity for the email-code step
 * (`rememberClaudeProfile`): Better Auth may refuse the sign-in before any
 * other hook sees the profile.
 */
export async function mapClaudeProfileToUser(profile: GenericOAuthUserInfo) {
  const email = typeof profile.email === "string" ? profile.email : "";
  const name = profile.name?.trim() || email.split("@")[0] || "";
  await rememberClaudeProfile({ ...profile, name });
  const [first, ...rest] = name.split(/\s+/);
  const firstName = first || undefined;
  const lastName = rest.join(" ") || undefined;
  const fitsLimit = isFirstAndLastNameWithinLimit(
    firstName ?? "",
    lastName ?? "",
  );
  return {
    name,
    image: undefined,
    emailVerified: profile.email_verified === true,
    firstName: fitsLimit ? firstName : undefined,
    lastName: fitsLimit ? lastName : undefined,
  };
}

/**
 * What `/auth/social-providers` tells Web: which optional buttons to show.
 * X and Claude each need both credentials; Claude's button shows only on
 * CMO.xyz's MCP sign-in (ADR 0097).
 */
export function signInProviderFlags(
  credentials: Parameters<typeof getTwitterProviderOptions>[0] &
    Parameters<typeof getClaudeProviderConfig>[0],
): { twitter: boolean; claude: boolean } {
  return {
    twitter: Boolean(getTwitterProviderOptions(credentials)),
    claude: Boolean(getClaudeProviderConfig(credentials)),
  };
}

export const socialProviderOptions = {
  google: {
    clientId: env.GOOGLE_CLIENT_ID,
    clientSecret: env.GOOGLE_CLIENT_SECRET,
    disableIdTokenSignIn: true,
    overrideUserInfoOnSignIn: false,
    mapProfileToUser,
  },
  microsoft: {
    clientId: env.MICROSOFT_CLIENT_ID,
    clientSecret: env.MICROSOFT_CLIENT_SECRET,
    disableIdTokenSignIn: true,
    overrideUserInfoOnSignIn: false,
    mapProfileToUser: mapMicrosoftProfileToUser,
  },
  twitter: getTwitterProviderOptions(env),
} satisfies BetterAuthOptions["socialProviders"];

export const accountOptions = {
  accountLinking: {
    enabled: true,
    trustedProviders: [...TRUSTED_SOCIAL_PROVIDER_IDS],
    // requireLocalEmailVerified omitted so the 1.7 default (true) applies.
  },
  // The key derives from BETTER_AUTH_SECRET, or from the first entry of
  // BETTER_AUTH_SECRETS when that is set. To rotate, set BETTER_AUTH_SECRETS
  // and keep BETTER_AUTH_SECRET as the legacy key: replacing it in place makes
  // the encrypted tokens unreadable. Turning this off needs a decrypt backfill
  // first, or Better Auth returns the stored ciphertext as the token. Tokens
  // stored before this stay plaintext until the provider sends new ones, and
  // Better Auth still reads them. idToken is never encrypted (SOK-1178).
  encryptOAuthTokens: true,
} satisfies BetterAuthOptions["account"];

interface MappedProfileNameImage {
  name: string;
  image?: string;
  [key: string]: unknown;
}

interface MappedSocialProfile extends MappedProfileNameImage {
  emailVerified: boolean;
}

interface SocialProfile {
  name: string;
  picture: string;
  given_name?: string;
  family_name?: string;
}

interface MicrosoftEmailClaims {
  email?: string | undefined;
  xms_edov?: unknown;
  verified_primary_email?: unknown;
  verified_secondary_email?: unknown;
}

/**
 * Whether Microsoft's ID token proves its `email`: `xms_edov` says the
 * domain's owner is verified, the `verified_*_email` lists hold proven
 * addresses. All are optional claims of the Entra app registration
 * (https://learn.microsoft.com/en-us/entra/identity-platform/optional-claims-reference).
 * `email_verified` is not an Entra claim, so it is not read.
 */
function isMicrosoftEmailProven(claims: MicrosoftEmailClaims): boolean {
  const email = claims.email?.toLowerCase();
  if (!email) return false;
  // Documented as a boolean, but tokens also carry it as 1 or a string.
  if ([true, 1, "1", "true"].some((value) => value === claims.xms_edov)) {
    return true;
  }
  return [claims.verified_primary_email, claims.verified_secondary_email]
    .flat()
    .some(
      (address) =>
        typeof address === "string" && address.toLowerCase() === email,
    );
}

async function mapMicrosoftProfileToUser(
  profile: SocialProfile & MicrosoftEmailClaims,
): Promise<MappedSocialProfile> {
  return {
    ...(await mapProfileToUser(profile)),
    emailVerified: isMicrosoftEmailProven(profile),
  };
}

// Better Auth spreads this after its provider emailVerified.
async function mapProfileToUser(
  profile: SocialProfile,
): Promise<MappedSocialProfile> {
  const mapped = await mapProfileNameAndImage(profile);
  // Prefills the onboarding form. A provider may leave either claim out.
  const firstName = profile.given_name?.trim() || undefined;
  const lastName = profile.family_name?.trim() || undefined;
  // The user create hook refuses an overlong name; onboarding asks instead of
  // the sign-up failing.
  const fitsLimit = isFirstAndLastNameWithinLimit(
    firstName ?? "",
    lastName ?? "",
  );
  return {
    ...mapped,
    firstName: fitsLimit ? firstName : undefined,
    lastName: fitsLimit ? lastName : undefined,
    emailVerified: true,
  };
}

async function mapProfileNameAndImage(profile: {
  name: string;
  picture: string | undefined;
}): Promise<MappedProfileNameImage> {
  try {
    return await pTimeout(mapProfileToUserInner(profile), {
      milliseconds: env.BETTER_AUTH_PROFILE_PICTURE_TIMEOUT,
    });
  } catch (error) {
    Sentry.captureException(error);
    // In the OAuth callback's request. The name stays out: personal data.
    recordCoreError(
      { operation: "social_profile_mapping" },
      {
        message: "Signed a user in without their profile picture",
        why: "Fetching or storing the provider's profile picture failed or timed out",
        fix: "Nothing for the user; they can upload a picture later. Sentry has the error.",
        cause: error,
      },
      {
        profilePicture: profile.picture?.startsWith("data:")
          ? { kind: "data-uri", length: profile.picture.length }
          : { kind: "url" },
      },
    );
    return {
      name: profile.name,
      image: undefined,
    };
  }
}

async function mapProfileToUserInner(profile: {
  name: string;
  picture: string | undefined;
}): Promise<MappedProfileNameImage> {
  const profilePicture = profile.picture;

  if (!profilePicture) {
    return {
      name: profile.name,
      image: undefined,
    };
  }

  if (z.httpUrl().safeParse(profilePicture).success) {
    return {
      name: profile.name,
      image: profilePicture,
    };
  }

  const imageURL = await uploadProfileImage(profilePicture);
  return {
    name: profile.name,
    image: imageURL ?? undefined,
  };
}
