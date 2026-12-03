import { X509Certificate } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { isIP } from "node:net";
import { isAbsolute } from "node:path";
import { getCACertificates } from "node:tls";
import { domainToASCII } from "node:url";
import { checkMigrateDeployEnv } from "../../src/helpers/migrate-deploy-preflight.js";
import { sqlTableLayoutFromEnv } from "../../src/sql-tables.js";
import { digest, RehearsalError } from "./catalog.js";

type Env = Record<string, string | undefined>;
type Role = "shared" | "mainnet" | "preprod";
type Operation = "deploy" | "reset" | "rehearsal";

function refuse(reason: string): never {
  throw new RehearsalError(reason);
}

function checkEnvironment(env: Env) {
  // pg reads the real process environment even when admission receives a snapshot.
  for (const source of [env, process.env]) {
    if (Object.keys(source).some((key) => key.startsWith("PG")))
      refuse("Inherited PostgreSQL settings refused.");
    if (
      ["NODE_EXTRA_CA_CERTS", "SSL_CERT_FILE", "SSL_CERT_DIR"].some(
        (key) => source[key] !== undefined,
      ) ||
      /(?:^|[\s"'])--use[-_](?:openssl|system)[-_]ca(?:[\s"'=]|$)/.test(
        source.NODE_OPTIONS ?? "",
      )
    )
      refuse("Inherited TLS trust settings refused.");
  }
  // The Prisma child reads this setting from the deployment process.
  const path = process.env.NETWORK_DEPLOY_CA_FILE;
  const snapshot = env.NETWORK_DEPLOY_CA_FILE;
  try {
    if (snapshot !== undefined && snapshot !== path) throw new Error();
    if (path === undefined) return getCACertificates("bundled");
    if (!isAbsolute(path) || !statSync(path).isFile()) throw new Error();
    // Prisma reads one PEM certificate, while node-pg accepts a bundle.
    const pem = readFileSync(path, "utf8").trim();
    if (
      !/^-----BEGIN CERTIFICATE-----\r?\n[A-Za-z0-9+/=\r\n]+-----END CERTIFICATE-----$/.test(
        pem,
      )
    )
      throw new Error();
    return new X509Certificate(pem).toString();
  } catch {
    return refuse("Invalid PostgreSQL CA file.");
  }
}

function parseUrl(input: string | undefined) {
  try {
    // WHATWG URL otherwise silently removes dot segments, tabs and newlines.
    if (
      !input ||
      /[\s\\#\p{Cc}]/u.test(input) ||
      !/^postgres(?:ql)?:\/\/[^@/?]+@[^@/?]+\/[^/?]+(?:\?[^#]*)?$/i.test(input)
    )
      throw new Error();
    const url = new URL(input);
    const host = url.hostname.toLowerCase();
    const database = decodeURIComponent(url.pathname.slice(1));
    const user = decodeURIComponent(url.username);
    const password = decodeURIComponent(url.password);
    if (
      !user ||
      !password ||
      !database ||
      database.includes("/") ||
      [user, password, database].some((value) => /\p{Cc}/u.test(value)) ||
      host.includes("%") ||
      !(
        host.startsWith("[") ||
        (domainToASCII(host) === host &&
          host
            .split(".")
            .every((label) =>
              /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label),
            ))
      ) ||
      url.port === "0"
    )
      throw new Error();
    const query = url.searchParams;
    const mode = query.get("sslmode");
    const binding = query.get("channel_binding");
    if (
      query.size !== Number(mode !== null) + Number(binding !== null) ||
      (mode !== null &&
        !["disable", "require", "verify-full"].includes(mode)) ||
      (binding !== null && binding !== "require")
    )
      throw new Error();
    url.port ||= "5432";
    const credentials = { user, password, database };
    return { url, host, credentials, mode, channelBinding: binding } as const;
  } catch {
    return refuse("Invalid PostgreSQL destination or URL option.");
  }
}

function direct(
  parsed: ReturnType<typeof parseUrl>,
  listeners: readonly string[] | undefined,
  rehearsal: boolean,
  ca: ReturnType<typeof checkEnvironment>,
) {
  const { url, host, credentials } = parsed;
  url.protocol = "postgresql:";
  url.hostname = host;
  url.username = encodeURIComponent(credentials.user);
  url.password = encodeURIComponent(credentials.password);
  url.pathname = "/" + encodeURIComponent(credentials.database);
  if (/(?:^|[.-])(?:pooler|pgbouncer)(?:[.-]|$)/.test(host))
    refuse("Direct PostgreSQL endpoint required.");
  const approved = listeners?.some((entry) => {
    const listener = entry.toLowerCase();
    return listener === url.host || (url.port === "5432" && listener === host);
  });
  if (listeners && !approved) refuse("PostgreSQL listener is not approved.");
  const local = approved && (host === "127.0.0.1" || host === "localhost");
  const mode =
    parsed.mode ??
    (rehearsal && local && !parsed.channelBinding ? "disable" : "verify-full");
  if (mode === "disable" && parsed.channelBinding)
    refuse("Channel binding requires TLS.");
  if (mode === "disable" && !local)
    refuse("Plaintext requires an approved loopback listener.");
  url.search = mode === "disable" ? "sslmode=disable" : "sslmode=verify-full";
  const address = host.startsWith("[") ? host.slice(1, -1) : host;
  // pg verifies numeric hosts against IP SANs via tls.connect's host option.
  // RFC 6066 forbids sending an IP address as the SNI server name.
  const ssl =
    mode === "disable"
      ? (false as const)
      : {
          ca,
          rejectUnauthorized: true,
          ...(isIP(address) ? {} : { servername: host }),
        };
  return {
    url,
    endpointDigest: digest(JSON.stringify([host, url.port])),
    pgConfig: {
      host: address,
      port: Number(url.port),
      ...credentials,
      ssl,
      enableChannelBinding: parsed.channelBinding === "require",
    },
  };
}

/** --allow-host accepts a hostname for 5432 or host:port for another listener. */
export function rehearsalDestination(
  input: string | undefined,
  listeners: readonly string[],
) {
  const ca = checkEnvironment(process.env);
  const parsed = parseUrl(input);
  // Existing rehearsal baselines hashed the original host and escaped path.
  const { hostname, port, pathname } = parsed.url;
  const databaseChecksum = digest(JSON.stringify([hostname, port, pathname]));
  return { ...direct(parsed, listeners, true, ca), databaseChecksum };
}

/** The operator supplies a direct listener. Hostname checks recognize known pooler names.
 * The Prisma child decides whether its engine supports the requested channel binding.
 */
export function admitDestination(
  operation: Operation,
  role: Role,
  env: Env,
  listeners?: readonly string[],
) {
  let layout;
  try {
    layout = sqlTableLayoutFromEnv(env);
  } catch {
    return refuse("Invalid PostgreSQL schema layout.");
  }
  if (
    layout.shared !== "shared" ||
    layout.mainnet !== "mainnet" ||
    layout.preprod !== "preprod" ||
    Object.keys(env).filter((key) => key.startsWith("DATABASE_SCHEMA_"))
      .length !== 3
  )
    refuse("Literal shared, mainnet and preprod schema names required.");
  if (
    !["shared", "mainnet", "preprod"].includes(role) ||
    !["deploy", "reset", "rehearsal"].includes(operation) ||
    (operation === "reset" && role !== "preprod")
  )
    refuse("Unknown placement operation or schema role.");
  const ca = checkEnvironment(env);
  const input =
    operation === "deploy"
      ? env.DATABASE_URL_UNPOOLED
      : operation === "reset"
        ? env.PREPROD_RESET_URL
        : env.NETWORK_REHEARSAL_URL;
  const parsed = parseUrl(input);
  if (operation === "deploy" && env.VERCEL_ENV === "preview") {
    const pooled = parseUrl(env.DATABASE_URL);
    if (
      pooled.mode === "disable" ||
      parsed.url.port !== pooled.url.port ||
      !checkMigrateDeployEnv({
        VERCEL: "1",
        VERCEL_ENV: "preview",
        DATABASE_URL: pooled.url.href,
        DATABASE_URL_UNPOOLED: parsed.url.href,
      }).ok
    )
      refuse("Preview PostgreSQL destinations disagree.");
  }
  const { pgConfig, endpointDigest, url } = direct(
    parsed,
    operation === "deploy" ? listeners : (listeners ?? []),
    operation === "rehearsal",
    ca,
  );
  const destination = {
    pgConfig,
    endpointDigest,
    role,
    ...(parsed.channelBinding && { channelBinding: parsed.channelBinding }),
  };
  return pgConfig.ssl
    ? { ...destination, transport: "tls" as const, prismaUrl: url.href }
    : { ...destination, transport: "loopback" as const };
}

export type Destination = ReturnType<typeof admitDestination>;
