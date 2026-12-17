import { spawnSync } from "node:child_process";
import { lookup as dnsLookup } from "node:dns";
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:http";
import {
  BlockList,
  connect,
  isIP,
  type LookupFunction,
  type Socket,
} from "node:net";
import { homedir, tmpdir } from "node:os";
import {
  basename,
  delimiter,
  dirname,
  isAbsolute,
  join,
  resolve,
  sep,
} from "node:path";

import {
  assertPinnedClaude,
  CLAUDE_CODE_SESSION_META,
  CLAUDE_TURN_SETTINGS,
  carriesClaude,
  readClaudeCredential,
} from "./claude-code.js";

const SANDBOX_EXEC = "/usr/bin/sandbox-exec";

/** System files every process reads; none hold user data or keychains. */
const SYSTEM_READ = ["/usr/lib", "/usr/share", "/System", "/private/etc"];
const DEVICES = ["/dev/null", "/dev/zero", "/dev/random", "/dev/urandom"];

/** The root symlinks (`/etc` → `/private/etc`) every path lookup crosses. */
const ROOT_LINKS = ["/etc", "/var", "/tmp"];

/**
 * Mach services Node and a TLS client resolve. Codex verifies TLS through
 * Security.framework, which needs SecurityServer. That service does not
 * hand out keychain items by itself: the client must read the keychain
 * file, and the profile reads none (`~/Library` and `/Library` are denied).
 * `chat-runtime.test.ts` proves it with an unlocked keychain.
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

/** The proxy drops a tunnel that stays silent this long. */
const TUNNEL_IDLE_MS = 5 * 60_000;
const TUNNEL_CONNECT_MS = 10_000;

export interface ConfineAgentOptions {
  /** The owner's `--acp` words: executable and arguments. */
  command: string[];
  /**
   * The agent's working directory; it may read it, never write it. Claude
   * Code takes none: it gets an empty one per turn.
   */
  cwd?: string;
  /**
   * The owner's dedicated agent configuration and credentials. Read-only:
   * each turn sees a snapshot of its files through a fresh writable home.
   */
  home?: string;
  /** Variables the owner passes on purpose (`--agent-env`), already resolved. */
  env: NodeJS.ProcessEnv;
  /** `host` or `host:port` the agent may reach through the parent's proxy, for model inference. */
  inferenceHosts: string[];
  /**
   * The Coworker this runtime serves (`credentialOwner`): a Claude Code
   * credential must have been saved for it.
   */
  owner?: string;
  /** The owner's PATH, to find a bare executable. */
  path?: string;
}

interface ConfinedTurn {
  command: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  /** Credential values found in `home`, never to be posted to the Room. */
  secrets: string[];
  /** `_meta` for `session/new`: Claude Code's restrictions, bound to the adapter. */
  sessionMeta?: Record<string, unknown>;
  close(): void;
}

export interface ConfinedAgent {
  prepareTurn(): ConfinedTurn;
  close(): Promise<void>;
}

function real(path: string): string {
  return realpathSync.native(path);
}

/**
 * `real`, but a folder not made yet (the install's) counts under its nearest
 * existing parent. A link that cannot be resolved is unsafe, not absent.
 */
function seen(path: string): string {
  const absolute = resolve(path);
  if (lstatSync(absolute, { throwIfNoEntry: false }))
    try {
      return real(absolute);
    } catch {
      throw new Error(`${path} is a link that cannot be resolved`);
    }
  const parent = dirname(absolute);
  return parent === absolute
    ? absolute
    : join(seen(parent), basename(absolute));
}

function within(path: string, parent: string): boolean {
  return (
    path === parent ||
    path.startsWith(parent.endsWith(sep) ? parent : parent + sep)
  );
}

/** A directory that would hand the agent the user account or a shared system tree. */
function refuseBroad(path: string, what: string): void {
  const home = real(homedir());
  const shared = [
    "/usr",
    "/opt",
    "/bin",
    "/sbin",
    "/System",
    "/Library",
    "/Applications",
    "/private",
    "/private/tmp",
    "/private/var",
    real(tmpdir()),
  ];
  if (
    path === sep ||
    within(home, path) ||
    shared.includes(path) ||
    path === "/usr/local" ||
    path === "/opt/homebrew"
  ) {
    throw new Error(
      `${what} must be its own directory, not /, a system folder, the temporary folder or your home folder`,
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

/** The `node_modules` directory an agent file is installed in, through `node_modules` itself. */
function packageRoot(file: string): string {
  const marker = `${sep}node_modules${sep}`;
  const at = file.indexOf(marker);
  if (at === -1) {
    throw new Error(
      "--acp must name an agent installed with npm in a directory of its own (…/node_modules/…)",
    );
  }
  const root = file.slice(0, at + marker.length - 1);
  refuseBroad(dirname(root), "The agent's install directory");
  return root;
}

/** A script whose `#!` line names Node runs as `node script`, so no `env` or shell is needed. */
function isNodeScript(file: string): boolean {
  const head = readFileSync(file).subarray(0, 128).toString("latin1");
  return /^#![^\n]*\bnode\b/u.test(head);
}

/**
 * The Node binary and the libraries it loads outside the system, as dyld
 * opens them: Homebrew's Node links dozens through `/opt/homebrew/opt`
 * symlinks, and the sandbox checks each link as well as its target.
 */
function nodeFiles(node: string): string[] {
  const run = spawnSync(node, ["-e", ""], {
    env: { DYLD_PRINT_SEARCHING: "1" },
    encoding: "utf8",
  });
  const files = new Set([node]);
  for (const match of run.stderr.matchAll(/found: [^"]*"(\/[^"]+)"/gu)) {
    const file = resolve(match[1]);
    if (within(file, "/usr/lib") || within(file, "/System")) continue;
    symlinkChain(file, files);
  }
  return [...files];
}

/** A path, every symlink met while resolving it, and each path in between. */
function symlinkChain(start: string, out: Set<string>): void {
  let path = start;
  for (let hops = 0; hops < 40; hops += 1) {
    out.add(path);
    const parts = path.split(sep).filter(Boolean);
    let prefix = "";
    let next: string | undefined;
    for (const [index, part] of parts.entries()) {
      prefix += sep + part;
      if (lstatSync(prefix).isSymbolicLink()) {
        out.add(prefix);
        const target = resolve(dirname(prefix), readlinkSync(prefix));
        next = join(target, ...parts.slice(index + 1));
        break;
      }
    }
    if (next === undefined) return;
    path = next;
  }
}

/** Quotes a path as an SBPL string. */
function sbpl(path: string): string {
  if (/["\\\p{Cc}]/u.test(path)) {
    throw new Error(`The path ${JSON.stringify(path)} cannot be sandboxed`);
  }
  return `"${path}"`;
}

function ancestors(paths: string[]): string[] {
  const all = new Set<string>();
  for (let path of paths) {
    while (path !== sep) {
      path = dirname(path);
      all.add(path);
    }
  }
  return [...all];
}

export interface SeatbeltPolicy {
  /** Directories the agent reads. */
  read: string[];
  /** Single files the agent reads (Node and its libraries). */
  readFiles: string[];
  /** The one directory the agent writes. */
  write: string;
  /** Directories whose files may run, and single executables. */
  exec: string[];
  execFiles: string[];
  proxyPort?: number;
}

/**
 * The Seatbelt profile: deny by default. Read the system libraries, Node,
 * the agent's `node_modules`, `--cwd` and the read-only snapshot; write
 * only this turn's home; run only Node and the agent's own executables;
 * connect only to the parent's proxy. Children inherit it, so a shell or
 * tool the agent starts is held too.
 */
export function seatbeltProfile(policy: SeatbeltPolicy): string {
  const subpaths = (paths: string[]) =>
    paths.map((path) => `(subpath ${sbpl(path)})`).join(" ");
  const literals = (paths: string[]) =>
    paths.map((path) => `(literal ${sbpl(path)})`).join(" ");
  const readable = [...SYSTEM_READ, ...policy.read, policy.write];
  return [
    "(version 1)",
    "(deny default)",
    "(allow process-fork)",
    `(allow process-exec ${subpaths(policy.exec)} ${literals(policy.execFiles)})`,
    "(allow signal (target same-sandbox))",
    "(allow sysctl-read)",
    '(allow ipc-posix-shm-read-data (ipc-posix-name "apple.shm.notification_center"))',
    `(allow mach-lookup ${MACH_SERVICES.map((name) => `(global-name "${name}")`).join(" ")})`,
    // Path lookups stat every parent directory; contents stay unreadable.
    `(allow file-read-metadata ${literals([...ROOT_LINKS, ...ancestors([...readable, ...policy.readFiles])])})`,
    `(allow file-read* (literal "/") ${subpaths(readable)} ${literals([...policy.readFiles, ...DEVICES])})`,
    `(allow file-write* (subpath ${sbpl(policy.write)}) (literal "/dev/null"))`,
    ...(policy.proxyPort === undefined
      ? []
      : [
          `(allow network-outbound (remote ip "localhost:${policy.proxyPort}"))`,
        ]),
  ].join("\n");
}

/** `host:port` with a port Node can dial. */
export function parseHost(entry: string): string {
  const match = /^([a-z0-9.-]+)(?::(\d{1,5}))?$/iu.exec(entry.trim());
  const port = Number(match?.[2] ?? 443);
  if (!match || port < 1 || port > 65_535) {
    throw new Error(
      `--allow-inference-host ${entry} is not a host or host:port`,
    );
  }
  return `${match[1].toLowerCase()}:${port}`;
}

/** Addresses a hostname must never resolve to: this computer and private networks. */
const PRIVATE = new BlockList();
for (const [network, prefix, type] of [
  ["0.0.0.0", 8, "ipv4"],
  ["10.0.0.0", 8, "ipv4"],
  ["100.64.0.0", 10, "ipv4"],
  ["127.0.0.0", 8, "ipv4"],
  ["169.254.0.0", 16, "ipv4"],
  ["172.16.0.0", 12, "ipv4"],
  ["198.18.0.0", 15, "ipv4"],
  ["192.168.0.0", 16, "ipv4"],
  ["224.0.0.0", 3, "ipv4"],
  ["::", 128, "ipv6"],
  ["::1", 128, "ipv6"],
  ["64:ff9b::", 96, "ipv6"],
  ["fc00::", 7, "ipv6"],
  ["fe80::", 10, "ipv6"],
  ["ff00::", 8, "ipv6"],
] as const) {
  PRIVATE.addSubnet(network, prefix, type);
}

/**
 * Resolves an allowed hostname to its public addresses only, so DNS cannot
 * point the agent at this computer or the owner's network.
 */
const publicLookup: LookupFunction = (hostname, options, callback) => {
  dnsLookup(hostname, { ...options, all: true }, (error, addresses) => {
    const usable = error
      ? []
      : addresses.filter(
          ({ address, family }) =>
            !PRIVATE.check(address, family === 6 ? "ipv6" : "ipv4"),
        );
    if (usable.length === 0) {
      callback(error ?? new Error("resolves only to private addresses"), "");
    } else if (options.all) {
      callback(null, usable);
    } else {
      callback(null, usable[0].address, usable[0].family);
    }
  });
};

/**
 * An HTTP CONNECT proxy on loopback that tunnels only to the named
 * inference hosts. It is the agent's only way out of its sandbox.
 */
async function startInferenceProxy(
  hosts: string[],
): Promise<{ port: number; close(): Promise<void> }> {
  const allowed = new Set(hosts.map(parseHost));
  const sockets = new Set<Socket>();
  const track = (socket: Socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  };
  const server: Server = createServer((_request, response) => {
    response.writeHead(403).end();
  });
  server.on("connect", (request, client: Socket, head) => {
    track(client);
    const target = String(request.url ?? "").toLowerCase();
    if (!allowed.has(target)) {
      client.end("HTTP/1.1 403 Forbidden\r\n\r\n");
      return;
    }
    const at = target.lastIndexOf(":");
    const host = target.slice(0, at);
    // Node skips the lookup callback for IP literals.
    if (isIP(host) && PRIVATE.check(host)) {
      client.end("HTTP/1.1 403 Forbidden\r\n\r\n");
      return;
    }
    const upstream = connect({
      host,
      port: Number(target.slice(at + 1)),
      lookup: publicLookup,
      autoSelectFamily: true,
      timeout: TUNNEL_CONNECT_MS,
    });
    track(upstream);
    upstream.once("connect", () => {
      upstream.setTimeout(TUNNEL_IDLE_MS);
      client.setTimeout(TUNNEL_IDLE_MS);
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      upstream.write(head);
      upstream.pipe(client);
      client.pipe(upstream);
    });
    upstream.once("error", () => {
      if (client.writable && !upstream.readyState.startsWith("open"))
        client.end("HTTP/1.1 502 Bad Gateway\r\n\r\n");
    });
    for (const [one, other] of [
      [upstream, client],
      [client, upstream],
    ] as const) {
      one.on("error", () => other.destroy());
      one.on("close", () => other.destroy());
      one.on("timeout", () => {
        one.destroy();
        other.destroy();
      });
    }
    client.on("error", () => client.destroy());
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("The proxy has no port");
  return {
    port: address.port,
    async close() {
      for (const socket of sockets) socket.destroy();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

/** String values in the JSON files of the agent home: its tokens and keys. */
function credentialValues(home: string): string[] {
  const values = new Set<string>();
  const collect = (value: unknown): void => {
    if (typeof value === "string" && value.length >= 16) values.add(value);
    else if (value && typeof value === "object")
      for (const item of Object.values(value)) collect(item);
  };
  const visit = (directory: string) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) visit(path);
      else if (entry.isFile() && entry.name.endsWith(".json")) {
        try {
          if (statSync(path).size <= 1_000_000)
            collect(JSON.parse(readFileSync(path, "utf8")));
        } catch {
          // Not JSON: nothing to collect.
        }
      }
    }
  };
  visit(home);
  return [...values];
}

/** Copy configuration files into a read-only snapshot and link to it from the writable home. */
function snapshotHome(source: string, snapshot: string, target: string): void {
  mkdirSync(snapshot);
  for (const entry of readdirSync(source, { withFileTypes: true })) {
    const from = join(source, entry.name);
    const copy = join(snapshot, entry.name);
    const to = join(target, entry.name);
    if (entry.isDirectory()) {
      mkdirSync(to);
      snapshotHome(from, copy, to);
    } else if (entry.isFile()) {
      copyFileSync(from, copy);
      symlinkSync(copy, to);
    }
  }
}

/**
 * Wraps the owner's agent command in an OS sandbox, or refuses: a host
 * that cannot confine the agent never runs it. Only macOS Seatbelt is
 * supported; ACP permission answers alone do not hold a harness that
 * runs its own tools.
 */
/**
 * The folder rules `confineAgent` enforces: `--cwd`, the
 * install's `node_modules` and `--agent-home` are each their own folder and do
 * not overlap. `coworkers setup` checks them before it reports Ready.
 */
export function checkAgentFolders(
  cwdPath: string | undefined,
  modulesPath: string,
  homePath: string | undefined,
): void {
  const cwd = cwdPath === undefined ? undefined : seen(cwdPath);
  const modules = seen(modulesPath);
  const home = homePath === undefined ? undefined : seen(homePath);
  if (cwd) refuseBroad(cwd, "--cwd");
  refuseBroad(dirname(modules), "The agent's install directory");
  if (cwd && (within(cwd, modules) || within(modules, cwd))) {
    throw new Error("--cwd must not overlap the agent's install");
  }
  if (home) {
    refuseBroad(home, "--agent-home");
    if (
      [cwd, modules].some(
        (path) => path && (within(home, path) || within(path, home)),
      )
    ) {
      throw new Error(
        "--agent-home must not overlap --cwd or the agent's install",
      );
    }
  }
}

/** What npm writes (the install folder) must not overlap the working folder or the agent home. */
export function checkInstallPrefix(
  prefix: string,
  cwdPath: string | undefined,
  homePath: string | undefined,
): void {
  const root = seen(prefix);
  refuseBroad(root, "The agent's install directory");
  for (const [path, flag] of [
    [cwdPath, "--cwd"],
    [homePath, "--agent-home"],
  ] as const) {
    if (path === undefined) continue;
    const other = seen(path);
    if (within(root, other) || within(other, root))
      throw new Error(`${flag} must not overlap the agent's install folder`);
  }
}

const CLAUDE_HOST = "api.anthropic.com:443";

/**
 * The rules for an install that runs Claude Code, decided by the install,
 * not by saved choices or flags: only the pinned adapter, no `--cwd`, no
 * `--agent-env`, only `api.anthropic.com`, and the credential from the agent
 * home's private credential file.
 */
function claudeProfile(
  options: ConfineAgentOptions,
  agentFile: string,
  modules: string,
  args: string[],
  home: string | undefined,
) {
  assertPinnedClaude(agentFile, modules, args);
  if (options.cwd !== undefined)
    throw new Error(
      "Claude Code gets an empty working folder of its own: drop --cwd.",
    );
  if (Object.keys(options.env).length)
    throw new Error("Claude Code takes no --agent-env.");
  if (options.inferenceHosts.some((host) => parseHost(host) !== CLAUDE_HOST))
    throw new Error("Claude Code reaches only api.anthropic.com.");
  if (!options.owner)
    throw new Error(
      "Claude Code runs only for the Coworker it was set up for.",
    );
  const credential = home && readClaudeCredential(home, options.owner);
  if (!credential)
    throw new Error(
      "Claude Code has no model credential in its agent home. Run `sokosumi coworkers setup --agent claude-code`.",
    );
  return { credential };
}

export async function confineAgent(
  options: ConfineAgentOptions,
): Promise<ConfinedAgent> {
  if (process.platform !== "darwin" || !existsSync(SANDBOX_EXEC)) {
    throw new Error(
      "runtime serve runs the agent only inside an OS sandbox, and this computer has none it supports (macOS). The agent was not started.",
    );
  }
  const node = real(process.execPath);
  const [word, ...args] = options.command;
  const executable = real(resolveExecutable(word, options.path));
  let command: string[];
  let agentFile: string;
  let agentArgs = args;
  if (executable === node) {
    if (!args[0] || !isAbsolute(args[0]))
      throw new Error("--acp: node needs the agent script's absolute path");
    agentFile = real(args[0]);
    agentArgs = args.slice(1);
    command = [node, agentFile, ...agentArgs];
  } else {
    agentFile = executable;
    command = isNodeScript(executable)
      ? [node, executable, ...args]
      : [executable, ...args];
  }
  const modules = packageRoot(agentFile);
  const home = options.home === undefined ? undefined : real(options.home);
  // Fails closed: anything carrying Claude Code gets its rules or does not run.
  const claude = carriesClaude(agentFile, modules)
    ? claudeProfile(options, agentFile, modules, agentArgs, home)
    : undefined;
  if (!claude && options.cwd === undefined)
    throw new Error("runtime serve requires --cwd DIR");
  const cwd = options.cwd === undefined ? undefined : real(options.cwd);
  checkAgentFolders(cwd, modules, home);
  const inferenceHosts = claude ? [CLAUDE_HOST] : options.inferenceHosts;
  const readFiles = nodeFiles(node);
  const state = real(mkdtempSync(join(tmpdir(), "sokosumi-agent-")));
  const proxy = inferenceHosts.length
    ? await startInferenceProxy(inferenceHosts).catch((error) => {
        rmSync(state, { recursive: true, force: true });
        throw error;
      })
    : undefined;
  const profileFor = (write: string, read: string) =>
    seatbeltProfile({
      read: [read, modules],
      readFiles,
      write,
      exec: [modules],
      execFiles: [node],
      proxyPort: proxy?.port,
    });
  // A profile this macOS rejects, or a Node it cannot load, fails before the key is read.
  // Homebrew's OpenSSL reads its config from /opt/homebrew/etc; the agent gets none.
  const base = { OPENSSL_CONF: "/dev/null" };
  const probe = spawnSync(
    SANDBOX_EXEC,
    ["-p", profileFor(join(state, "probe"), cwd ?? state), node, "-e", ""],
    { env: base },
  );
  if (probe.status !== 0) {
    await proxy?.close();
    rmSync(state, { recursive: true, force: true });
    throw new Error(
      "The OS sandbox could not start Node with the agent's profile. The agent was not started.",
    );
  }

  const proxyUrl = proxy && `http://127.0.0.1:${proxy.port}`;
  let nextTurn = 0;
  return {
    prepareTurn() {
      const turn = join(state, `turn-${++nextTurn}`);
      const close = () => rmSync(turn, { recursive: true, force: true });
      const turnHome = join(turn, "home");
      // Claude Code: a generated home and an empty working folder, so no
      // owner settings, CLAUDE.md, MCP config or plugin reaches the session.
      const snapshot = home && !claude ? join(turn, "snapshot") : undefined;
      const turnCwd = claude ? join(turn, "cwd") : (cwd as string);
      try {
        mkdirSync(turnHome, { recursive: true });
        if (home && snapshot) snapshotHome(home, snapshot, turnHome);
        mkdirSync(join(turnHome, "tmp"), { recursive: true, mode: 0o700 });
        if (claude) {
          mkdirSync(turnCwd);
          mkdirSync(join(turnHome, ".claude"));
          writeFileSync(
            join(turnHome, ".claude", "settings.json"),
            JSON.stringify(CLAUDE_TURN_SETTINGS),
          );
        }
        return {
          command: [
            SANDBOX_EXEC,
            "-p",
            seatbeltProfile({
              read: [turnCwd, modules, ...(snapshot ? [snapshot] : [])],
              readFiles,
              write: turnHome,
              exec: [modules],
              execFiles: [node],
              proxyPort: proxy?.port,
            }),
            ...command,
          ],
          cwd: turnCwd,
          env: {
            ...options.env,
            ...base,
            ...(claude && {
              [claude.credential.name]: claude.credential.value,
              CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
            }),
            PATH: [dirname(node), "/usr/bin", "/bin"].join(delimiter),
            HOME: turnHome,
            TMPDIR: join(turnHome, "tmp"),
            // Claude Code ignores TMPDIR and wants a private /tmp/claude-UID otherwise.
            CLAUDE_CODE_TMPDIR: join(turnHome, "tmp"),
            ...(proxyUrl && {
              HTTPS_PROXY: proxyUrl,
              HTTP_PROXY: proxyUrl,
              ALL_PROXY: proxyUrl,
              https_proxy: proxyUrl,
              http_proxy: proxyUrl,
              all_proxy: proxyUrl,
            }),
          },
          ...(claude && { sessionMeta: CLAUDE_CODE_SESSION_META }),
          secrets: claude
            ? [claude.credential.value]
            : snapshot
              ? credentialValues(snapshot)
              : [],
          close,
        };
      } catch (error) {
        close();
        throw error;
      }
    },
    async close() {
      await proxy?.close();
      rmSync(state, { recursive: true, force: true });
    },
  };
}
