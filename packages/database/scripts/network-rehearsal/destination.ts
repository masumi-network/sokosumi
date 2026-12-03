import { isIP } from "node:net";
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
  }
}

function parseUrl(input: string | undefined) {
  try {
    // WHATWG URL otherwise silently removes dot segments, tabs and newlines.
    if (
      !input ||
      /[\s\\#\u0000-\u001f\u007f]/u.test(input) ||
      !/^postgres(?:ql)?:\/\/[^/?]+\/[^/?]+(?:\?[^#]*)?$/i.test(input)
    )
      throw new Error();
    const url = new URL(input);
    const host = url.hostname.toLowerCase();
    const database = decodeURIComponent(url.pathname.slice(1));
    const user = decodeURIComponent(url.username);
    const password = decodeURIComponent(url.password);
    if (
      !user ||
      !database ||
      database.includes("/") ||
      [user, password, database].some((value) =>
        /[\u0000-\u001f\u007f]/u.test(value),
      ) ||
      !host ||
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
    const params = [...url.searchParams];
    if (
      params.length &&
      !(
        params.length === 1 &&
        params[0][0] === "sslmode" &&
        ["disable", "require", "verify-full"].includes(params[0][1])
      )
    )
      throw new Error();
    url.port ||= "5432";
    return { url, host, user, password, database };
  } catch {
    return refuse("Invalid PostgreSQL destination or URL option.");
  }
}

function direct(
  parsed: ReturnType<typeof parseUrl>,
  listeners: readonly string[] | undefined,
  rehearsal: boolean,
) {
  const { url, host, user, password, database } = parsed;
  url.hostname = host;
  url.username = encodeURIComponent(user);
  url.password = encodeURIComponent(password);
  url.pathname = "/" + encodeURIComponent(database);
  if (host.includes("-pooler.") || host.endsWith("-pooler"))
    refuse("Direct PostgreSQL endpoint required.");
  const approved = listeners?.some((entry) => {
    const listener = entry.toLowerCase();
    return listener === url.host || (url.port === "5432" && listener === host);
  });
  if (listeners && !approved) refuse("PostgreSQL listener is not approved.");
  const local = approved && (host === "127.0.0.1" || host === "localhost");
  const mode =
    url.searchParams.get("sslmode") ??
    (rehearsal && local ? "disable" : "verify-full");
  if (mode === "disable" && !local)
    refuse("Plaintext requires an approved loopback listener.");
  url.search = "";
  url.searchParams.set(
    "sslmode",
    mode === "disable" ? "disable" : "verify-full",
  );
  const address = host.startsWith("[") ? host.slice(1, -1) : host;
  const config = {
    host: address,
    port: Number(url.port),
    user,
    password,
    database,
  };
  // pg verifies numeric hosts against IP SANs via tls.connect's host option.
  // RFC 6066 forbids sending an IP address as the SNI server name.
  const ssl = isIP(address)
    ? { rejectUnauthorized: true }
    : { rejectUnauthorized: true, servername: host };
  return {
    url,
    endpointDigest: digest(JSON.stringify([host, url.port])),
    pgConfig: { ...config, ssl: mode === "disable" ? (false as const) : ssl },
  };
}

/** --allow-host accepts a hostname for 5432 or host:port for another listener. */
export function rehearsalDestination(
  input: string | undefined,
  listeners: readonly string[],
) {
  checkEnvironment(process.env);
  const parsed = parseUrl(input);
  // Existing rehearsal baselines hashed the original host and escaped path.
  const { hostname, port, pathname } = parsed.url;
  const databaseChecksum = digest(JSON.stringify([hostname, port, pathname]));
  return { ...direct(parsed, listeners, true), databaseChecksum };
}

export function admitDestination(
  operation: Operation,
  role: Role,
  env: Env,
  listeners?: readonly string[],
) {
  const layout = sqlTableLayoutFromEnv(env);
  if (
    layout.shared !== "shared" ||
    layout.mainnet !== "mainnet" ||
    layout.preprod !== "preprod" ||
    Object.keys(env).some(
      (key) =>
        key.startsWith("DATABASE_SCHEMA_") &&
        ![
          "DATABASE_SCHEMA_SHARED",
          "DATABASE_SCHEMA_MAINNET",
          "DATABASE_SCHEMA_PREPROD",
        ].includes(key),
    )
  )
    refuse("Literal shared, mainnet and preprod schema names required.");
  if (
    !["shared", "mainnet", "preprod"].includes(role) ||
    !["deploy", "reset", "rehearsal"].includes(operation)
  )
    refuse("Unknown placement operation or schema role.");
  checkEnvironment(env);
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
      pooled.url.searchParams.get("sslmode") === "disable" ||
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
  );
  const destination = { pgConfig, endpointDigest, role };
  return pgConfig.ssl
    ? { ...destination, transport: "tls" as const, prismaUrl: url.href }
    : { ...destination, transport: "loopback" as const };
}

export type Destination = ReturnType<typeof admitDestination>;
