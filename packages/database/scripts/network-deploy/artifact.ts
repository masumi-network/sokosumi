import { createHash } from "node:crypto";
import fs, { readdirSync, readFileSync, realpathSync } from "node:fs";
import { createRequire, syncBuiltinESMExports } from "node:module";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { parentPort, Worker, workerData } from "node:worker_threads";
import type { PrismaConfig } from "prisma/config";

export const packageRoot = resolve(import.meta.dirname, "../..");
export const roles = ["shared", "mainnet", "preprod"] as const;
export type Role = (typeof roles)[number];
export const targetVariable = "NETWORK_DEPLOY_TARGET";
export type ChildEnv = Record<string, string>;

function packageFile(path: string) {
  const name = relative(packageRoot, realpathSync(path));
  if (name.startsWith(`..${sep}`) || isAbsolute(name)) throw new Error();
  return join(packageRoot, name);
}

function fileChecksum(file: string) {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

function history(directory: string) {
  const config = packageFile(join(directory, "prisma.config.ts"));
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
export const releaseArtifact: DeployArtifact | null = null;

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
// Arm the read guard at module evaluation: Node itself reads its own loader flags.
async function checkConfig({ config, schema, path }: History) {
  const original = process.env;
  const target = original[targetVariable];
  let refused = false;
  function refuse(): never {
    refused = true;
    throw new Error();
  }
  function allow(key: PropertyKey) {
    if (key !== targetVariable) refuse();
  }
  const { loadConfigFromFile } = createRequire(
    import.meta.resolve("prisma/config"),
  )("@prisma/config") as {
    loadConfigFromFile(input: {
      configRoot: string;
      configFile: string;
    }): Promise<{ config?: PrismaConfig; resolvedPath?: string }>;
  };
  // Only Prisma's config helpers are part of the pinned runtime. Check imports
  // before evaluation, including dependencies that run before module statements.
  const { default: ts } = await import("@typescript/typescript6");
  if (
    ts
      .preProcessFile(readFileSync(config, "utf8"), true, true)
      .importedFiles.some(
        ({ fileName }: { fileName: string }) => fileName !== "prisma/config",
      )
  )
    refuse();
  let guarded: NodeJS.ProcessEnv | undefined;
  process.argv = [
    process.execPath,
    join(packageRoot, "node_modules/.bin/prisma"),
    "migrate",
    "deploy",
    "--config",
    config,
  ];
  process.cwd = () => packageRoot;
  process.once("deploy-config-env", () => {
    guarded = new Proxy(original, {
      set: refuse,
      defineProperty: refuse,
      deleteProperty: refuse,
      get(values, key) {
        allow(key);
        return Reflect.get(values, key);
      },
      has(values, key) {
        allow(key);
        return Reflect.has(values, key);
      },
      ownKeys: refuse,
      getOwnPropertyDescriptor(values, key) {
        allow(key);
        return Reflect.getOwnPropertyDescriptor(values, key);
      },
    });
    process.env = guarded;
    syncBuiltinESMExports();
  });
  // Prisma loads the pinned module through c12/jiti. Instrument only the bytes
  // returned for that file in this worker, leaving the artifact on disk intact.
  const read = fs.readFileSync;
  fs.readFileSync = new Proxy(read, {
    apply(fn, self, args) {
      const bytes = Reflect.apply(fn, self, args);
      if (args[0] !== config) return bytes;
      const prefix = 'process.emit("deploy-config-env");\n';
      return typeof bytes === "string"
        ? prefix + bytes
        : Buffer.concat([Buffer.from(prefix), bytes]);
    },
  });
  syncBuiltinESMExports();
  try {
    const { config: effective, resolvedPath } = await loadConfigFromFile({
      configRoot: packageRoot,
      configFile: config,
    });
    if (
      !guarded ||
      process.env !== guarded ||
      !target ||
      resolvedPath !== config ||
      effective?.datasource?.url !== target ||
      effective.schema !== schema ||
      effective.migrations?.path !== path ||
      refused
    )
      throw new Error();
  } finally {
    process.env = original;
    fs.readFileSync = read;
    syncBuiltinESMExports();
  }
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
