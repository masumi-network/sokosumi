import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { createServer, type Server } from "node:http";
import { connect } from "node:net";
import { homedir, tmpdir } from "node:os";
import { delimiter, dirname, isAbsolute, join, sep } from "node:path";

const SANDBOX_EXEC = "/usr/bin/sandbox-exec";

/** Read-only system locations a Node or native agent needs to start; none hold user data. */
const SYSTEM_READ = [
  "/usr",
  "/bin",
  "/sbin",
  "/System",
  "/Library",
  "/private/etc",
  "/private/var/db",
  "/dev",
];

/**
 * Mach services Node and a TLS client resolve. Codex verifies TLS through
 * Security.framework, which needs SecurityServer; keychain items stay behind
 * their per-app ACLs, and the agent cannot run `/usr/bin/security`.
 */
const MACH_SERVICES = [
  "com.apple.SecurityServer",
  "com.apple.system.opendirectoryd.libinfo",
  "com.apple.system.notification_center",
  "com.apple.SystemConfiguration.configd",
  "com.apple.trustd",
  "com.apple.trustd.agent",
  "com.apple.logd",
  "com.apple.diagnosticd",
];

export interface ConfineAgentOptions {
  /** The owner's `--acp` words: executable and arguments. */
  command: string[];
  /** The agent's working directory; it may read it, never write it. */
  cwd: string;
  /** The agent's only writable directory and its `HOME`; a fresh one when absent. */
  home?: string;
  /** Variables the owner passes on purpose (`--agent-env`), already resolved. */
  env: NodeJS.ProcessEnv;
  /** `host` or `host:port` the agent may reach through the parent's proxy, for model inference. */
  inferenceHosts: string[];
  /** The owner's PATH, to find a bare executable. */
  path?: string;
}

export interface ConfinedAgent {
  command: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  close(): Promise<void>;
}

function real(path: string): string {
  return realpathSync(path);
}

function within(path: string, parent: string): boolean {
  return (
    path === parent ||
    path.startsWith(parent.endsWith(sep) ? parent : parent + sep)
  );
}

/** A directory that would hand the agent the whole user account. */
function refuseBroad(path: string, what: string): void {
  const home = real(homedir());
  if (path === sep || within(home, path)) {
    throw new Error(
      `${what} must be its own directory, not / or your home folder`,
    );
  }
}

function resolveExecutable(word: string, path: string | undefined): string {
  if (isAbsolute(word)) return word;
  for (const directory of (path ?? "").split(delimiter)) {
    if (!directory) continue;
    const candidate = join(directory, word);
    if (existsSync(candidate)) return candidate;
  }
  throw new Error(`--acp: ${word} is not on PATH`);
}

/**
 * Where an agent file is installed: the directory holding its first
 * `node_modules`, or the file's own directory. The agent may read and run
 * anything there, so the owner installs it in a directory of its own.
 */
function installRoot(file: string): string {
  const resolved = real(file);
  const marker = `${sep}node_modules${sep}`;
  const at = resolved.indexOf(marker);
  const root = at === -1 ? dirname(resolved) : resolved.slice(0, at);
  refuseBroad(root, "The agent's install directory");
  return root;
}

/** Quotes a path as an SBPL string. */
function sbpl(path: string): string {
  if (/["\\\p{Cc}]/u.test(path)) {
    throw new Error(`The path ${JSON.stringify(path)} cannot be sandboxed`);
  }
  return `"${path}"`;
}

/**
 * The Seatbelt profile: deny by default, read the system, the agent's
 * install, Node and the working directory, write only its home, run only
 * the agent's own executables, and connect only to the parent's proxy.
 * Children inherit it, so a shell or tool the agent starts is held too.
 */
export function seatbeltProfile(policy: {
  read: string[];
  write: string[];
  exec: string[];
  proxyPort?: number;
}): string {
  const subpaths = (paths: string[]) =>
    paths.map((path) => `(subpath ${sbpl(path)})`).join(" ");
  return [
    "(version 1)",
    "(deny default)",
    "(allow process-fork)",
    `(allow process-exec ${subpaths(policy.exec)} (literal "/usr/bin/env"))`,
    "(allow signal (target same-sandbox))",
    "(allow sysctl-read)",
    "(allow ipc-posix-shm-read-data ipc-posix-shm-write-data ipc-posix-shm-read-metadata)",
    `(allow mach-lookup ${MACH_SERVICES.map((name) => `(global-name "${name}")`).join(" ")})`,
    // Existence and size, not contents: Node resolves paths component by component.
    "(allow file-read-metadata)",
    `(allow file-read* (literal "/") ${subpaths([...SYSTEM_READ, ...policy.read, ...policy.write])})`,
    `(allow file-write* ${subpaths(policy.write)} (literal "/dev/null"))`,
    ...(policy.proxyPort === undefined
      ? []
      : [
          `(allow network-outbound (remote ip "localhost:${policy.proxyPort}"))`,
        ]),
  ].join("\n");
}

function parseHost(entry: string): string {
  const match = /^([a-z0-9.-]+)(?::(\d{1,5}))?$/iu.exec(entry.trim());
  if (!match)
    throw new Error(
      `--allow-inference-host ${entry} is not a host or host:port`,
    );
  return `${match[1].toLowerCase()}:${match[2] ?? "443"}`;
}

/**
 * An HTTP CONNECT proxy on loopback that tunnels only to the named
 * inference hosts. It is the agent's only way out of its sandbox.
 */
async function startInferenceProxy(
  hosts: string[],
): Promise<{ port: number; server: Server }> {
  const allowed = new Set(hosts.map(parseHost));
  const server = createServer((_request, response) => {
    response.writeHead(403).end();
  });
  server.on("connect", (request, client, head) => {
    const target = String(request.url ?? "").toLowerCase();
    const [host, port] = target.split(":");
    if (!allowed.has(target) || !host || !port) {
      client.end("HTTP/1.1 403 Forbidden\r\n\r\n");
      return;
    }
    const upstream = connect(Number(port), host, () => {
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      upstream.write(head);
      upstream.pipe(client);
      client.pipe(upstream);
    });
    upstream.on("error", () => client.destroy());
    client.on("error", () => upstream.destroy());
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("The proxy has no port");
  return { port: address.port, server };
}

/**
 * Wraps the owner's agent command in an OS sandbox, or refuses: a host
 * that cannot confine the agent never runs it. Only macOS Seatbelt is
 * supported; ACP permission answers alone do not hold a harness that
 * runs its own tools.
 */
export async function confineAgent(
  options: ConfineAgentOptions,
): Promise<ConfinedAgent> {
  if (process.platform !== "darwin" || !existsSync(SANDBOX_EXEC)) {
    throw new Error(
      "runtime serve runs the agent only inside an OS sandbox, and this computer has none it supports (macOS). The agent was not started.",
    );
  }
  const cwd = real(options.cwd);
  refuseBroad(cwd, "--cwd");
  const node = real(process.execPath);
  const nodeRoot = dirname(dirname(node));
  const [word, ...args] = options.command;
  const executable = real(resolveExecutable(word, options.path));
  const roots = new Set([installRoot(executable)]);
  for (const arg of args) {
    if (isAbsolute(arg) && existsSync(arg)) roots.add(installRoot(arg));
  }

  const ownHome = options.home === undefined;
  const home = real(
    options.home ?? mkdtempSync(join(tmpdir(), "sokosumi-agent-")),
  );
  if (!ownHome) refuseBroad(home, "--agent-home");
  for (const path of [cwd, nodeRoot, ...roots]) {
    if (within(home, path) || within(path, home)) {
      throw new Error(
        "--agent-home must not overlap --cwd or the agent's install",
      );
    }
  }
  const tmp = join(home, "tmp");
  mkdirSync(tmp, { recursive: true });

  const proxy = options.inferenceHosts.length
    ? await startInferenceProxy(options.inferenceHosts)
    : undefined;
  const profile = seatbeltProfile({
    read: [cwd, nodeRoot, ...roots],
    write: [home],
    exec: [nodeRoot, ...roots],
    proxyPort: proxy?.port,
  });
  // A profile this macOS rejects fails here, not on the first turn.
  const probe = spawnSync(SANDBOX_EXEC, ["-p", profile, node, "-e", ""], {
    env: {},
  });
  if (probe.status !== 0) {
    proxy?.server.close();
    if (ownHome) rmSync(home, { recursive: true, force: true });
    throw new Error(
      "The OS sandbox refused the agent's profile. The agent was not started.",
    );
  }

  const proxyUrl = proxy && `http://127.0.0.1:${proxy.port}`;
  const env: NodeJS.ProcessEnv = {
    ...options.env,
    PATH: [dirname(node), "/usr/bin", "/bin"].join(delimiter),
    HOME: home,
    TMPDIR: tmp,
    ...(proxyUrl && {
      HTTPS_PROXY: proxyUrl,
      HTTP_PROXY: proxyUrl,
      ALL_PROXY: proxyUrl,
      https_proxy: proxyUrl,
      http_proxy: proxyUrl,
      all_proxy: proxyUrl,
    }),
  };
  return {
    command: [SANDBOX_EXEC, "-p", profile, executable, ...args],
    cwd,
    env,
    async close() {
      if (proxy) {
        proxy.server.closeAllConnections();
        await new Promise((resolve) => proxy.server.close(resolve));
      }
      if (ownHome) rmSync(home, { recursive: true, force: true });
    },
  };
}
