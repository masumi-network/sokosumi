import { execFile } from "node:child_process";
import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

const run = promisify(execFile);
const coreRoot = fileURLToPath(new URL("../..", import.meta.url));
const entry = join(coreRoot, "scripts/hono-cli-app.ts");
const LOCAL_SOCKET = /^(127\.0\.0\.1|::1|localhost):\d+$|^\//;

// Every host here is reserved (`.invalid`), so a leak fails DNS instead of
// reaching anything; the harness records the attempt either way.
const HOSTILE: Record<string, string> = {
  VERCEL_ENV: "production",
  DATABASE_URL: "postgresql://canary:canary@db.canary.invalid:5432/prod",
  REDIS_URL: "redis://default:canary@redis.canary.invalid:6379",
  BLOB_READ_WRITE_TOKEN: "vercel_blob_rw_canary_canary",
  SENTRY_DSN: "https://canary@sentry.canary.invalid/1",
  STRIPE_SECRET_KEY: "sk_live_canary",
  CANARY_SECRET: "canary",
};

/**
 * Loads the CLI entry the way `pnpm hono` does, answers a few requests, then
 * prints every outbound connection and DNS lookup, the hostile keys still in
 * the environment, and whether Sentry started.
 */
const HARNESS = `
import dns from "node:dns";
import net from "node:net";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const hits = [];
const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  const first = Array.isArray(args[0]) ? args[0][0] : args[0];
  const options = typeof first === "object" && first !== null ? first : { port: first, host: args[1] };
  const hit = options.path ?? \`\${options.host ?? "localhost"}:\${options.port}\`;
  hits.push(hit);
  if (!${LOCAL_SOCKET}.test(hit)) {
    throw new Error(\`Unexpected socket connection to \${hit}\`);
  }
  return connect.apply(this, args);
};
const lookup = dns.lookup;
dns.lookup = function (host, ...rest) {
  hits.push(\`dns:\${host}\`);
  return lookup.call(this, host, ...rest);
};

if (process.argv[5] === "--probe-socket") {
  // Node rejects this port before sending traffic if the guard misses the probe.
  net.connect({ host: "192.0.2.1", port: 65536 });
  process.exit(0);
}

const { default: app } = await import(process.argv[2]);
for (const path of ["/health", "/health/ready", "/v1/users/me", "/auth/get-session", "/.well-known/oauth-protected-resource"]) {
  await app.request(path);
}
await new Promise((resolve) => setTimeout(resolve, 1000));
const require = createRequire(process.argv[3]);
const Sentry = await import(pathToFileURL(require.resolve("@sentry/node")).href);
console.log("CANARY " + JSON.stringify({
  hits,
  leaked: Object.keys(JSON.parse(process.argv[4])).filter((key) => process.env[key] === JSON.parse(process.argv[4])[key]),
  databaseUrl: process.env.DATABASE_URL,
  sentry: Boolean(Sentry.getClient()),
}));
process.exit(0);
`;

describe("hono-cli-app", () => {
  let cwd: string;

  beforeAll(async () => {
    // The CLI runs from a directory with `src/` and a `.env`: a hostile one here.
    cwd = await mkdtemp(join(tmpdir(), "hono-cli-canary-"));
    await symlink(join(coreRoot, "src"), join(cwd, "src"));
    await writeFile(
      join(cwd, ".env"),
      Object.entries(HOSTILE)
        .map(([key, value]) => `${key}=${value}`)
        .join("\n"),
    );
    await writeFile(join(cwd, "harness.mjs"), HARNESS);
  });

  afterAll(async () => {
    await rm(cwd, { recursive: true, force: true });
  });

  const start = (env: Record<string, string>, ...args: string[]) =>
    run(
      process.execPath,
      [
        "--import",
        import.meta.resolve("tsx"),
        join(cwd, "harness.mjs"),
        entry,
        join(coreRoot, "package.json"),
        JSON.stringify(HOSTILE),
        ...args,
      ],
      {
        cwd,
        env: {
          PATH: process.env.PATH ?? "",
          TSX_TSCONFIG_PATH: join(coreRoot, "tsconfig.json"),
          ...env,
        },
        timeout: 90_000,
      },
    );

  it("refuses a numeric non-loopback destination before connecting", async () => {
    await expect(start({}, "--probe-socket")).rejects.toMatchObject({
      stderr: expect.stringContaining(
        "Unexpected socket connection to 192.0.2.1:65536",
      ),
    });
  });

  it("reaches no outside service from a hostile .env and inherited env", async () => {
    const { VERCEL_ENV: _refusedSeparately, ...inherited } = HOSTILE;
    const { stdout } = await start(inherited);
    const line = stdout.split("\n").find((l) => l.startsWith("CANARY "));
    expect(line, stdout.slice(-2000)).toBeDefined();
    const result = JSON.parse(line?.slice("CANARY ".length) ?? "{}");

    expect(result.leaked).toEqual([]);
    expect(result.sentry).toBe(false);
    expect(result.databaseUrl).toBe(
      "postgresql://hono-cli@127.0.0.1:9/hono_cli",
    );
    for (const hit of result.hits as string[]) {
      expect(hit).toMatch(LOCAL_SOCKET);
    }
  }, 120_000);

  it("refuses an inherited VERCEL_ENV", async () => {
    await expect(
      start({ VERCEL_ENV: HOSTILE.VERCEL_ENV ?? "" }),
    ).rejects.toMatchObject({
      stderr: expect.stringContaining("never on Vercel"),
    });
  }, 120_000);
});
