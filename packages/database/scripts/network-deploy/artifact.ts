import { createHash } from "node:crypto";
import { lstatSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { parentPort, Worker, workerData } from "node:worker_threads";
import type { PrismaConfig } from "prisma/config";

export const packageRoot = resolve(import.meta.dirname, "../..");
export const roles = ["shared", "mainnet", "preprod"] as const;
export type Role = (typeof roles)[number];
export const targetVariable = "NETWORK_DEPLOY_TARGET";
export type ChildEnv = Record<string, string>;
export const deployConfigText = `import { defineConfig, env } from "prisma/config";

export default defineConfig({
  schema: "./schema.prisma",
  migrations: { path: "./migrations" },
  datasource: { url: env("NETWORK_DEPLOY_TARGET") },
});
`;

function packageFile(path: string) {
  const name = relative(packageRoot, realpathSync(path));
  if (name === ".." || name.startsWith(`..${sep}`) || isAbsolute(name))
    throw new Error();
  return join(packageRoot, name);
}

function fileChecksum(file: string) {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

function history(directory: string) {
  const config = packageFile(join(directory, "prisma.config.ts"));
  if (!readFileSync(config).equals(Buffer.from(deployConfigText)))
    throw new Error("deployment config refused");
  for (
    let directory = dirname(config);
    directory !== packageRoot;
    directory = dirname(directory)
  ) {
    if (
      ["package.json", "node_modules"].some((name) =>
        lstatSync(join(directory, name), { throwIfNoEntry: false }),
      )
    )
      throw new Error(
        `a deploy config and everything it loads is pinned: ${directory}`,
      );
  }
  if (
    JSON.parse(readFileSync(join(packageRoot, "package.json"), "utf8"))
      ?.name !== "@sokosumi/database"
  )
    throw new Error(
      `a deploy config and everything it loads is pinned: ${packageRoot}`,
    );
  if (
    createRequire(config).resolve("prisma/config") !==
    createRequire(import.meta.url).resolve("prisma/config")
  )
    throw new Error("deployment config refused");
  const schema = packageFile(join(directory, "schema.prisma"));
  const path = packageFile(join(directory, "migrations"));
  const migrations = readdirSync(path, { withFileTypes: true })
    .filter((entry) => entry.name !== "migration_lock.toml")
    .map(({ name }) => name)
    .sort()
    .map((name) => ({
      name,
      checksum: fileChecksum(packageFile(join(path, name, "migration.sql"))),
    }));
  const digest = createHash("sha256")
    .update(fileChecksum(config))
    .update(fileChecksum(schema))
    .update(JSON.stringify(migrations))
    .digest("hex");
  return { config, schema, path, migrations, digest };
}

type History = ReturnType<typeof history>;
export type DeployArtifact = { roles: Record<Role, History>; digest: string };
export const releaseArtifact: DeployArtifact | null = buildArtifact(
  join(packageRoot, "network-migrations/shared"),
  join(packageRoot, "network-migrations/network"),
);

// The caller is the release registry (or its fixture), never a CLI parser.
export function buildArtifact(
  sharedDirectory: string,
  networkDirectory: string,
): DeployArtifact {
  const shared = history(sharedDirectory);
  const network = history(networkDirectory);
  if (
    shared.config === network.config ||
    shared.path === network.path ||
    shared.schema === network.schema
  )
    throw new Error("deployment config refused");
  return {
    roles: { shared, mainnet: network, preprod: network },
    digest: createHash("sha256")
      .update(shared.digest)
      .update(network.digest)
      .digest("hex"),
  };
}

// A worker runs the real module and Prisma helpers with per-role process.env.
async function checkConfig({ config, schema, path }: History) {
  const target = process.env[targetVariable];
  const { loadConfigFromFile } = createRequire(
    import.meta.resolve("prisma/config"),
  )("@prisma/config") as {
    loadConfigFromFile(input: {
      configRoot: string;
      configFile: string;
    }): Promise<{ config?: PrismaConfig; resolvedPath?: string }>;
  };
  const { config: effective, resolvedPath } = await loadConfigFromFile({
    configRoot: packageRoot,
    configFile: config,
  });
  if (
    !target ||
    resolvedPath !== config ||
    effective?.datasource?.url !== target ||
    effective.schema !== schema ||
    effective.migrations?.path !== path
  )
    throw new Error();
}

if (parentPort && workerData?.networkDeployConfig) {
  const port = parentPort;
  void checkConfig(workerData.networkDeployConfig).then(
    () => port.postMessage(true),
    () => port.postMessage(false),
  );
}

function matchesConfig(role: History, env: ChildEnv) {
  // Capture worker output even when loading a broken config.
  return new Promise<boolean>((done) => {
    const worker = new Worker(new URL("./artifact.ts", import.meta.url), {
      env,
      workerData: { networkDeployConfig: role },
      execArgv: [],
      stdout: true,
      stderr: true,
    });
    let matched = false;
    const timeout = setTimeout(() => {
      void worker.terminate();
    }, 15_000);
    worker.stdout.resume();
    worker.stderr.resume();
    worker.on("message", (value) => {
      matched = value === true;
    });
    worker.on("error", () => {
      matched = false;
    });
    worker.on("exit", (code) => {
      clearTimeout(timeout);
      done(code === 0 && matched);
    });
  });
}

export async function verifyArtifact(
  artifact: DeployArtifact,
  environments: Record<Role, ChildEnv>,
) {
  try {
    const { shared, mainnet } = artifact.roles;
    const current = buildArtifact(
      resolve(shared.config, ".."),
      resolve(mainnet.config, ".."),
    );
    if (!isDeepStrictEqual(artifact, current)) throw new Error();
    for (const role of roles) {
      if (!(await matchesConfig(current.roles[role], environments[role])))
        throw new Error();
    }
    return current;
  } catch {
    throw new Error("deployment config refused");
  }
}
