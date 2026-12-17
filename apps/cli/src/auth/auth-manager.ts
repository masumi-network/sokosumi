import { CliError } from "../cli/errors.js";
import { MAINNET_OAUTH_CLIENT_ID, resolveCliConfig } from "./config.js";
import { refreshAccessToken } from "./oauth.js";
import {
  type CredentialStore,
  createAuthCredentialStores,
  createCredentialStore,
} from "./secure-store.js";

export interface OAuthCredentials {
  authToken: string;
  refreshToken?: string | null;
  tokenType?: string;
  expiresAt?: string | null;
  /** The OAuth client the tokens were issued to; refresh always uses it. */
  clientId?: string;
}

interface UserApiKeyCredentials {
  apiKey: string;
  expiresAt?: string | null;
  target?: string;
}

export interface RefreshTokenRequest {
  authBaseUrl: string;
  clientId: string;
  clientSecret?: string;
  refreshToken: string;
  signal?: AbortSignal;
}

type RefreshTokenFn = (
  request: RefreshTokenRequest,
) => Promise<OAuthCredentials>;

export interface AuthEnvironment {
  readonly SOKOSUMI_AUTH_TOKEN?: string;
  readonly SOKOSUMI_API_KEY?: string;
  readonly SOKOSUMI_OAUTH_CLIENT_ID?: string;
  readonly SOKOSUMI_OAUTH_CLIENT_SECRET?: string;
  readonly SOKOSUMI_AUTH_URL?: string;
  readonly SOKOSUMI_API_URL?: string;
  readonly [key: string]: string | undefined;
}

interface AuthManagerOptions {
  credentialStore?: CredentialStore<OAuthCredentials>;
  apiKeyStore?: CredentialStore<UserApiKeyCredentials>;
  refreshTokenFn?: RefreshTokenFn;
  environment?: AuthEnvironment;
}

export function envBearerCredential(environment: AuthEnvironment): {
  method: "api-key" | "oauth";
  token: string;
} | null {
  const apiKey = String(environment.SOKOSUMI_API_KEY || "").trim();
  if (apiKey) return { method: "api-key", token: apiKey };
  const authToken = String(environment.SOKOSUMI_AUTH_TOKEN || "").trim();
  if (authToken) return { method: "oauth", token: authToken };
  return null;
}

function hasUsableExpiry(expiresAt: string | null | undefined): boolean {
  if (!expiresAt) return true;
  const expiry = Date.parse(expiresAt);
  return Number.isFinite(expiry) && Date.now() < expiry - 5 * 60 * 1000;
}

const REFRESH_TIMEOUT_MS = 30_000;

function validateOAuthCredentials(credentials: OAuthCredentials): void {
  if (
    !credentials ||
    typeof credentials !== "object" ||
    typeof credentials.authToken !== "string" ||
    credentials.authToken.trim().length === 0
  ) {
    throw new TypeError("authToken is required");
  }
}

interface ActiveRefresh {
  abort: AbortController;
  promise: Promise<string>;
  waiters: number;
}

function waitFor<T>(
  promise: Promise<T>,
  signal?: AbortSignal,
  onCallerAbort?: () => void,
): Promise<T> {
  if (!signal) return promise;
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      reject(signal.reason);
      onCallerAbort?.();
    };
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
  });
}

export class AuthManager {
  private readonly credentialStore: CredentialStore<OAuthCredentials>;
  private readonly apiKeyStore: CredentialStore<UserApiKeyCredentials>;
  private readonly refreshTokenFn: RefreshTokenFn;
  private readonly environment: AuthEnvironment;
  private credentials: OAuthCredentials | null | undefined;
  private apiKeyCredentials: UserApiKeyCredentials | null | undefined;
  private apiKeyPersistent: boolean;
  private activeRefresh: ActiveRefresh | null = null;

  constructor({
    credentialStore = createCredentialStore<OAuthCredentials>(),
    apiKeyStore = createCredentialStore<UserApiKeyCredentials>({
      accountName: "user-api-key",
    }),
    refreshTokenFn = refreshAccessToken,
    environment = process.env,
  }: AuthManagerOptions = {}) {
    this.credentialStore = credentialStore;
    this.apiKeyStore = apiKeyStore;
    this.refreshTokenFn = refreshTokenFn;
    this.environment = environment;
    this.credentials = undefined;
    this.apiKeyCredentials = undefined;
    this.apiKeyPersistent = true;
  }

  // Each OS vault read can trigger a macOS keychain prompt, so read lazily.
  private storedCredentials(): OAuthCredentials | null {
    if (this.credentials === undefined) {
      this.credentials = this.credentialStore.read();
    }
    return this.credentials;
  }

  private storedApiKeyCredentials(): UserApiKeyCredentials | null {
    if (this.apiKeyCredentials === undefined) {
      this.apiKeyCredentials = this.apiKeyStore.read();
    }
    return this.apiKeyCredentials;
  }

  saveCredentials(credentials: OAuthCredentials): OAuthCredentials {
    validateOAuthCredentials(credentials);
    this.credentialStore.write(credentials);
    this.credentials = credentials;
    return credentials;
  }

  saveApiKey(credentials: UserApiKeyCredentials): UserApiKeyCredentials {
    if (
      !credentials ||
      typeof credentials !== "object" ||
      typeof credentials.apiKey !== "string" ||
      credentials.apiKey.trim().length === 0
    ) {
      throw new TypeError("apiKey is required");
    }
    if (this.apiKeyStore.isSupported === false) {
      this.apiKeyCredentials = credentials;
      this.apiKeyPersistent = false;
      return credentials;
    }
    this.apiKeyStore.write(credentials);
    this.apiKeyCredentials = credentials;
    this.apiKeyPersistent = true;
    return credentials;
  }

  logout(): void {
    this.credentials = null;
    this.apiKeyCredentials = null;
    this.apiKeyPersistent = true;
    this.activeRefresh = null;
    this.credentialStore.clear();
    this.apiKeyStore.clear();
  }

  isTokenExpired(): boolean {
    const expiresAt = this.storedCredentials()?.expiresAt;
    if (!expiresAt) return false;
    const expiry = Date.parse(expiresAt);
    if (!Number.isFinite(expiry)) return true;
    return Date.now() >= expiry - 5 * 60 * 1000;
  }

  getAuthMethod(
    environment: AuthEnvironment = this.environment,
  ): "oauth" | "api-key" | null {
    const envBearer = envBearerCredential(environment);
    if (envBearer) return envBearer.method;
    const credentials = this.storedCredentials();
    if (credentials?.authToken && !this.isTokenExpired()) return "oauth";
    const apiKeyCredentials = this.storedApiKeyCredentials();
    if (
      apiKeyCredentials?.apiKey &&
      hasUsableExpiry(apiKeyCredentials.expiresAt)
    ) {
      return "api-key";
    }
    return credentials?.refreshToken ? "oauth" : null;
  }

  getAuthToken(environment: AuthEnvironment = this.environment): string | null {
    const envBearer = envBearerCredential(environment);
    if (envBearer) return envBearer.token;
    const credentials = this.storedCredentials();
    if (credentials?.authToken && !this.isTokenExpired()) {
      return credentials.authToken;
    }
    const apiKeyCredentials = this.storedApiKeyCredentials();
    if (
      apiKeyCredentials?.apiKey &&
      hasUsableExpiry(apiKeyCredentials.expiresAt)
    ) {
      return apiKeyCredentials.apiKey;
    }
    return null;
  }

  async getAuthTokenAsync({
    authBaseUrl,
    clientId,
    clientSecret,
    environment = this.environment,
    signal,
  }: {
    authBaseUrl?: string;
    clientId?: string;
    clientSecret?: string;
    environment?: AuthEnvironment;
    signal?: AbortSignal;
  } = {}): Promise<string | null> {
    // Never join a refresh that was aborted, and never race it with a second
    // rotation: wait for it to settle first, then read the credentials it may
    // have rotated. The signal is re-checked after every wait, with no gap
    // before the credentials are read.
    for (;;) {
      signal?.throwIfAborted();
      const refresh = this.activeRefresh;
      if (!refresh?.abort.signal.aborted) break;
      await waitFor(
        refresh.promise.catch(() => null),
        signal,
      );
    }
    const existing = this.getAuthToken(environment);
    if (existing) return existing;

    const stored = this.storedCredentials();
    const refreshToken = stored?.refreshToken || null;
    // A refresh token only works with the client it was issued to.
    const resolvedClientId = String(
      stored?.clientId ||
        clientId ||
        environment.SOKOSUMI_OAUTH_CLIENT_ID ||
        "",
    ).trim();
    if (!refreshToken || !resolvedClientId) return null;

    // The refresh is shared, so it must not take any one caller's signal: an
    // abort by the first caller would fail every caller that joined it. It
    // keeps its own bounded timeout; each caller only stops waiting on its own
    // signal. The connection closes early only when no caller is left waiting.
    if (!this.activeRefresh) {
      const abort = new AbortController();
      const promise = (async () => {
        let refreshed: Awaited<ReturnType<RefreshTokenFn>>;
        try {
          refreshed = await this.refreshTokenFn({
            authBaseUrl:
              authBaseUrl || resolveCliConfig({ env: environment }).authBaseUrl,
            clientId: resolvedClientId,
            clientSecret:
              clientSecret ||
              environment.SOKOSUMI_OAUTH_CLIENT_SECRET ||
              undefined,
            refreshToken,
            signal: AbortSignal.any([
              abort.signal,
              AbortSignal.timeout(REFRESH_TIMEOUT_MS),
            ]),
          });
        } catch (error) {
          if (error instanceof Error && error.name === "TimeoutError")
            throw new CliError("TIMEOUT", "Token refresh timed out.");
          throw error;
        }
        const nextCredentials: OAuthCredentials = {
          ...this.credentials,
          ...refreshed,
          authToken: refreshed.authToken,
          refreshToken: refreshed.refreshToken || refreshToken,
        };
        validateOAuthCredentials(nextCredentials);
        // The server already rotated the token, even if the vault write fails.
        this.credentials = nextCredentials;
        this.credentialStore.write(nextCredentials);
        return nextCredentials.authToken;
      })();
      const refresh: ActiveRefresh = { abort, promise, waiters: 0 };
      this.activeRefresh = refresh;
      // Clear on settle so a later caller never joins a stale refresh.
      const settled = () => {
        if (this.activeRefresh === refresh) this.activeRefresh = null;
      };
      promise.then(settled, settled);
    }

    const refresh = this.activeRefresh;
    refresh.waiters += 1;
    const token = await waitFor(refresh.promise, signal, () => {
      if (this.activeRefresh === refresh && --refresh.waiters === 0)
        refresh.abort.abort(signal?.reason);
    });
    signal?.throwIfAborted();
    return token;
  }

  getCredentials(): OAuthCredentials | null {
    return this.storedCredentials();
  }

  getApiKeyCredentials(): UserApiKeyCredentials | null {
    return this.storedApiKeyCredentials();
  }
  isApiKeyPersistent(): boolean {
    return this.apiKeyPersistent;
  }
}

const authManagerInstances = new Map<string, AuthManager>();

export function getAuthManager({
  targetScope = "mainnet",
  clientId = MAINNET_OAUTH_CLIENT_ID,
  environment = process.env,
}: {
  targetScope?: string;
  clientId?: string;
  environment?: AuthEnvironment;
} = {}): AuthManager {
  const key = `${targetScope}:${clientId}`;
  const existing = authManagerInstances.get(key);
  if (existing) return existing;
  const stores = createAuthCredentialStores<
    OAuthCredentials,
    UserApiKeyCredentials
  >({ targetScope, clientId });
  const manager = new AuthManager({
    credentialStore: stores.oauth,
    apiKeyStore: stores.apiKey,
    environment,
  });
  authManagerInstances.set(key, manager);
  return manager;
}
