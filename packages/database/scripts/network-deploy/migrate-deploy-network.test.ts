import { afterEach, expect, it, vi } from "vitest";
import { digest } from "../network-rehearsal/catalog.js";

const seen = vi.hoisted(() => ({
  admissions: [] as { pg: string[]; env: Record<string, string | undefined> }[],
  verify: vi.fn(),
}));

// Each admission records what reached the guard; the second one stops the run.
vi.mock("../network-rehearsal/destination.js", async () => ({
  ...(await vi.importActual<object>("../network-rehearsal/destination.js")),
  admitDestination: (
    _operation: string,
    _role: string,
    env: Record<string, string | undefined>,
  ) => {
    seen.admissions.push({
      pg: [...Object.keys(env), ...Object.keys(process.env)].filter((key) =>
        key.startsWith("PG"),
      ),
      env: { ...env },
    });
    if (seen.admissions.length > 1) throw new Error("admission stopped");
    return { endpointDigest: "0".repeat(64) };
  },
}));
vi.mock("../network-rehearsal/placement-session.js", async () => ({
  ...(await vi.importActual<object>(
    "../network-rehearsal/placement-session.js",
  )),
  withPlacement: async () => ({ outcome: "done", value: "bound" }),
}));
vi.mock("./artifact.js", async () => ({
  ...(await vi.importActual<object>("./artifact.js")),
  verifyArtifact: seen.verify,
}));

const kept = {
  DATABASE_URL: "postgresql://pooled.invalid/app",
  DATABASE_URL_UNPOOLED: "postgresql://direct.invalid/app",
  DATABASE_SCHEMA_SHARED: "shared",
  DATABASE_SCHEMA_MAINNET: "mainnet",
  DATABASE_SCHEMA_PREPROD: "preprod",
  NETWORK_PREPROD_ENABLED: "true",
  NETWORK_DEPLOY_CA_FILE: "/ca.pem",
  VERCEL_ENV: "preview",
};
// Today's five build names plus ones the host could add later.
const inherited = [
  "PGHOST",
  "PGHOST_UNPOOLED",
  "PGDATABASE",
  "PGPASSWORD",
  "PGUSER",
  "PGSSLROOTCERT",
  "PG_NEW_SETTING",
];
const argv = process.argv;

async function runEntry(env: Record<string, string>) {
  seen.admissions.length = 0;
  for (const [key, value] of Object.entries({ ...kept, ...env }))
    vi.stubEnv(key, value);
  for (const key of inherited) vi.stubEnv(key, "inherited");
  process.argv = [argv[0] ?? "node", "migrate-deploy-network.ts"];
  vi.resetModules();
  await import("./migrate-deploy-network.js");
  const code = process.exitCode;
  process.exitCode = undefined;
  return code;
}

afterEach(() => {
  process.argv = argv;
  process.exitCode = undefined;
  vi.unstubAllEnvs();
});

it("removes every PG-prefixed name and keeps the deploy's own variables for the supervisor alone", async () => {
  expect(await runEntry({})).toBe(2);
  expect(seen.admissions).toHaveLength(1);
  expect(seen.admissions[0]?.pg).toEqual([]);
  expect(seen.admissions[0]?.env).toMatchObject(kept);
  expect(seen.admissions[0]?.env.PATH).toBeDefined();
  expect(seen.verify).not.toHaveBeenCalled();
});

it("removes every PG-prefixed name for the preview gate and the supervisor after it", async () => {
  const parent = digest(JSON.stringify(["parent.invalid", "5432"]));
  expect(await runEntry({ NETWORK_PREVIEW_PARENT_DIGEST: parent })).toBe(2);
  expect(seen.admissions).toHaveLength(2);
  for (const admission of seen.admissions) {
    expect(admission.pg).toEqual([]);
    expect(admission.env).toMatchObject({
      ...kept,
      NETWORK_PREVIEW_PARENT_DIGEST: parent,
    });
    expect(admission.env.PATH).toBeDefined();
  }
  expect(seen.verify).not.toHaveBeenCalled();
});
