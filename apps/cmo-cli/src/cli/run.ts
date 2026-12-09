import { render } from "ink";
import { createElement } from "react";
import { openExternalUrl } from "../auth/oauth.js";
import type { CmoConfigStoreOptions } from "../auth/store.js";
import { CmoHarness, formatHelpText } from "../harness/engine.js";
import { formatCusoList } from "../harness/format.js";
import { formatOnboardingStatusText } from "../onboarding/formatters.js";
import {
  buildOnboardingStatusPayload,
  type OnboardingOverview,
  readSelfiePhotoBase64,
} from "../onboarding/state.js";
import { CmoTuiApp } from "../tui/app.js";

export interface CliIo {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  isTTY: boolean;
}

export interface RunCliOptions {
  argv: string[];
  io?: CliIo;
  cwd?: string;
  configStore?: CmoConfigStoreOptions;
  fetchImpl?: typeof fetch;
  openUrl?: (url: string) => void;
}

interface ParsedArgs {
  mcpUrl?: string;
  token?: string;
  projectId?: string;
  url?: string;
  brand?: string;
  selfie?: string;
  prompt?: string;
  inputJson?: string;
  interval?: string;
  status: boolean;
  noOpen: boolean;
  noWizard: boolean;
  json: boolean;
  help: boolean;
  version: boolean;
  positionals: string[];
}

const CLI_VERSION = "0.1.0";

function parseArgs(argv: string[]): ParsedArgs {
  const out: ParsedArgs = {
    status: false,
    noOpen: false,
    noWizard: false,
    json: false,
    help: false,
    version: false,
    positionals: [],
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "-h" || arg === "--help") {
      out.help = true;
    } else if (arg === "-v" || arg === "--version") {
      out.version = true;
    } else if (arg === "--json") {
      out.json = true;
    } else if (arg === "--status") {
      out.status = true;
    } else if (arg === "--no-open") {
      out.noOpen = true;
    } else if (arg === "--no-wizard") {
      out.noWizard = true;
    } else if ((arg === "-p" || arg === "--prompt") && argv[i + 1]) {
      out.prompt = argv[++i];
    } else if (arg === "--mcp-url" && argv[i + 1]) {
      out.mcpUrl = argv[++i];
    } else if (arg === "--token" && argv[i + 1]) {
      out.token = argv[++i];
    } else if (arg === "--project" && argv[i + 1]) {
      out.projectId = argv[++i];
    } else if (arg === "--url" && argv[i + 1]) {
      out.url = argv[++i];
    } else if (arg === "--brand" && argv[i + 1]) {
      out.brand = argv[++i];
    } else if (arg === "--selfie" && argv[i + 1]) {
      out.selfie = argv[++i];
    } else if (arg === "--input" && argv[i + 1]) {
      out.inputJson = argv[++i];
    } else if (arg === "--interval" && argv[i + 1]) {
      out.interval = argv[++i];
    } else if (arg.startsWith("-")) {
      throw new Error(`Unknown option: ${arg}`);
    } else {
      out.positionals.push(arg);
    }
  }

  return out;
}

function cliUsage(): string {
  return [
    "CMO.XYZ CLI (cmo) — Terminal agent harness for Cuso",
    "",
    "Usage:",
    "  cmo                              Launch interactive terminal harness (TUI)",
    "  cmo init [website-url]           Start or resume the 5-step onboarding wizard",
    "  cmo init --status [--json]       Print current onboarding step and next action",
    '  cmo -p "<message>"               Send a one-shot prompt to Cuso (supports @file.md)',
    "  cmo register [website] [name]    Create a CMO.XYZ account (browser sign-up + OAuth) or add a brand",
    "  cmo login [--token <token>]      Sign in via browser OAuth 2.1 or agent token",
    "  cmo logout                       Clear stored CMO.XYZ credentials",
    "  cmo status [section]             Show brand status (overview|brand_brain|strategy|calendar|drafts|channels|billing)",
    "  cmo projects | cusos             List your CMO.XYZ brands",
    "  cmo use <number|projectId>       Switch active CMO.XYZ brand",
    "  cmo plans [--interval year]      View CMO.XYZ pricing plans",
    "  cmo connect [provider]           Connect a social channel (x, linkedin, instagram, facebook, youtube, tiktok)",
    "  cmo approve [strategyId]         Approve the current marketing strategy draft",
    "  cmo subscribe [tier] [interval]  Open Polar checkout to subscribe or upgrade your plan",
    "  cmo seo | trends | competitors   Read weekly SEO, trend breakouts, or competitor intel",
    "  cmo drafts | history             Read drafts awaiting review or recent Cuso chat history",
    "  cmo tools                        List all live MCP tools on CMO.XYZ MCP",
    "  cmo call <tool> [--input '{}']   Call any cuso_* MCP tool directly",
    "",
    "Options:",
    "  -p, --prompt <text>   Run one prompt non-interactively",
    "  --url <website>       Website URL for `cmo init`",
    "  --brand <name>        Optional brand name for `cmo init`",
    "  --selfie <path>       Owner photo (JPEG/PNG/WebP, <3MB) for talking videos",
    "  --status              Print onboarding progress and exit (`cmo init --status`)",
    "  --no-open             Print browser URLs instead of opening automatically",
    "  --no-wizard           Skip automatic onboarding wizard when launching `cmo`",
    "  --project <id>        Target a specific CMO.XYZ project ID",
    "  --token <token>       Authenticate with a bearer token (or set CMO_TOKEN)",
    "  --mcp-url <url>       Override MCP server URL (default: https://api.sokosumi.com/mcp/cmo)",
    "  --json                Output machine-readable JSON",
    "  -h, --help            Show help",
    "  -v, --version         Show version",
    "",
    formatHelpText(),
  ].join("\n");
}

export async function runCmoCli(options: RunCliOptions): Promise<number> {
  const io: CliIo = options.io ?? {
    stdout: (text) => process.stdout.write(`${text}\n`),
    stderr: (text) => process.stderr.write(`${text}\n`),
    isTTY: Boolean(process.stdout.isTTY && process.stdin.isTTY),
  };

  let parsed: ParsedArgs;
  try {
    parsed = parseArgs(options.argv);
  } catch (err) {
    io.stderr(err instanceof Error ? err.message : String(err));
    return 1;
  }

  if (parsed.help) {
    io.stdout(cliUsage());
    return 0;
  }
  if (parsed.version) {
    io.stdout(CLI_VERSION);
    return 0;
  }

  const cwd = options.cwd ?? process.cwd();
  const harness = await CmoHarness.create({
    mcpUrl: parsed.mcpUrl,
    token: parsed.token,
    projectId: parsed.projectId,
    cwd,
    configStore: options.configStore,
    fetchImpl: options.fetchImpl,
  });

  const emitResult = (result: { text: string; data?: unknown }) => {
    if (parsed.json) {
      io.stdout(JSON.stringify(result.data ?? { text: result.text }, null, 2));
    } else if (result.text) {
      io.stdout(result.text);
    }
  };

  try {
    // 1. One-shot prompt mode (`cmo -p "..."`)
    if (parsed.prompt) {
      const result = await harness.executeInput(parsed.prompt, {
        onStatus: (msg) => {
          if (!parsed.json) io.stderr(`[cmo] ${msg}`);
        },
      });
      emitResult(result);
      return 0;
    }

    // 2. Interactive TUI mode (no subcommands + TTY)
    if (parsed.positionals.length === 0) {
      if (!io.isTTY) {
        io.stdout(cliUsage());
        return 0;
      }
      const instance = render(
        createElement(CmoTuiApp, {
          harness,
          cwd,
          autoWizard: !parsed.noWizard,
          openUrl: options.openUrl,
          noOpen: parsed.noOpen,
        }),
      );
      await instance.waitUntilExit();
      return 0;
    }

    // 3. Subcommands
    const [sub, ...rest] = parsed.positionals;
    const subLower = sub!.toLowerCase();

    if (subLower === "help") {
      io.stdout(cliUsage());
      return 0;
    }

    if (subLower === "init") {
      const initialUrl = parsed.url ?? rest[0];
      const initialBrandName =
        parsed.brand ?? (rest.length > 1 ? rest.slice(1).join(" ") : undefined);

      // Headless / status / JSON / non-TTY mode
      if (parsed.status || parsed.json || !io.isTTY) {
        const authenticated = harness.isAuthenticated;
        const cusos = authenticated
          ? await harness.syncProjects().catch(() => [])
          : [];

        // If caller passed a website URL while authenticated in non-interactive mode (without --status), hire it directly
        if (authenticated && initialUrl && !parsed.status) {
          await harness.hireBrand(initialUrl, initialBrandName);
        }

        const activeId = harness.activeProjectId ?? null;
        if (authenticated && activeId && parsed.selfie) {
          const { base64 } = await readSelfiePhotoBase64(parsed.selfie, cwd);
          await harness.client.callTool("cuso_presenter", {
            projectId: activeId,
            action: "set",
            photoBase64: base64,
            consent: true,
          });
        }

        const overview =
          authenticated && activeId
            ? (
                await harness.client
                  .callTool<OnboardingOverview>("cuso_get_status", {
                    projectId: activeId,
                    section: "overview",
                  })
                  .catch(() => ({ data: null }))
              ).data
            : null;

        const payload = buildOnboardingStatusPayload({
          authenticated,
          cusos,
          overview,
        });
        emitResult({
          text: formatOnboardingStatusText(payload),
          data: payload,
        });
        if (parsed.status || payload.wizardStep === "done") {
          return 0;
        }
        return 2;
      }

      // Interactive TTY onboarding wizard -> hands off seamlessly to CmoTuiApp when done
      const instance = render(
        createElement(CmoTuiApp, {
          harness,
          cwd,
          startInWizard: true,
          initialUrl,
          initialBrandName,
          initialSelfiePath: parsed.selfie,
          openUrl: options.openUrl,
          noOpen: parsed.noOpen,
        }),
      );
      await instance.waitUntilExit();
      return 0;
    }

    if (subLower === "register" || subLower === "signup") {
      const cmdLine =
        rest.length > 0 ? `/register ${rest.join(" ")}` : "/register";
      const result = await harness.executeInput(cmdLine, {
        openUrl: options.openUrl,
        onStatus: (msg) => {
          if (!parsed.json) io.stderr(`[cmo] ${msg}`);
        },
      });
      emitResult(result);
      return 0;
    }

    if (subLower === "login") {
      const cusos = parsed.token
        ? await harness.loginWithToken(parsed.token)
        : await harness.loginWithBrowser({
            openUrl: options.openUrl,
            onStatus: (msg) => {
              if (!parsed.json) io.stderr(`[cmo] ${msg}`);
            },
          });
      emitResult({
        text: formatCusoList(cusos, harness.activeProjectId),
        data: {
          authenticated: true,
          activeProjectId: harness.activeProjectId,
          cusos,
        },
      });
      return 0;
    }

    if (subLower === "logout") {
      await harness.logout();
      emitResult({
        text: "Signed out of CMO.XYZ.",
        data: { authenticated: false },
      });
      return 0;
    }

    if (subLower === "plans") {
      const interval = parsed.interval ?? rest[0] ?? "month";
      const result = await harness.executeInput(`/plans ${interval}`);
      emitResult(result);
      return 0;
    }

    if (subLower === "call") {
      const toolName = rest[0];
      if (!toolName) {
        throw new Error("Usage: cmo call <tool_name> [--input '{...}']");
      }
      const rawJson = parsed.inputJson ?? rest.slice(1).join(" ").trim();
      const result = await harness.executeInput(
        rawJson ? `/call ${toolName} ${rawJson}` : `/call ${toolName}`,
      );
      emitResult(result);
      return 0;
    }

    const slashMap: Record<string, string> = {
      status: "/status",
      brand: "/brand",
      plan: "/plan",
      strategy: "/plan",
      calendar: "/calendar",
      posts: "/posts",
      drafts: "/posts",
      channels: "/channels",
      accounts: "/channels",
      connect: "/connect",
      approve: "/approve",
      subscribe: "/subscribe",
      billing: "/billing",
      seo: "/seo",
      competitors: "/competitors",
      trends: "/trends",
      history: "/history",
      chat: "/history",
      cusos: "/cusos",
      projects: "/cusos",
      use: "/use",
      tools: "/tools",
      register: "/register",
      context: "/context",
    };

    if (subLower in slashMap) {
      const cmdLine =
        rest.length > 0
          ? `${slashMap[subLower]} ${rest.join(" ")}`
          : slashMap[subLower]!;
      const result = await harness.executeInput(cmdLine, {
        openUrl: parsed.noOpen
          ? undefined
          : (options.openUrl ?? openExternalUrl),
        onStatus: (msg) => {
          if (!parsed.json) io.stderr(`[cmo] ${msg}`);
        },
      });
      emitResult(result);
      return 0;
    }

    // Fallback: treat positional arguments as a direct natural-language prompt to Cuso
    const result = await harness.executeInput(parsed.positionals.join(" "), {
      onStatus: (msg) => {
        if (!parsed.json) io.stderr(`[cmo] ${msg}`);
      },
    });
    emitResult(result);
    return 0;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (parsed.json) {
      io.stdout(JSON.stringify({ error: message }, null, 2));
    } else {
      io.stderr(`Error: ${message}`);
    }
    return 1;
  }
}
