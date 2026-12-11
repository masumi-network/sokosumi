import { randomUUID } from "node:crypto";
import { refreshOAuthToken, runBrowserOAuthLogin } from "../auth/oauth.js";
import {
  type CmoConfig,
  type CmoConfigStoreOptions,
  clearCmoAuth,
  isTokenExpiringSoon,
  loadCmoConfig,
  resolveAccessToken,
  resolveMcpUrl,
  saveCmoConfig,
} from "../auth/store.js";
import {
  expandFileMentions,
  summarizeLocalWorkspace,
} from "../context/attachments.js";
import {
  CmoMcpClient,
  type McpProgressEvent,
  type McpToolDefinition,
} from "../mcp/client.js";
import {
  type ChatHistoryMessage,
  type CusoProjectSummary,
  formatChatHistory,
  formatCompetitorsSummary,
  formatCusoList,
  formatJsonCompact,
  formatPlans,
  formatSeoSummary,
  formatStatusSummary,
  formatToolsList,
  formatTrendsSummary,
} from "./format.js";

export interface SlashCommandSpec {
  name: string;
  aliases?: string[];
  usage: string;
  description: string;
}

export const SLASH_COMMANDS: readonly SlashCommandSpec[] = [
  {
    name: "/init",
    usage: "/init [website-url]",
    description: "Start or resume the 5-step CMO.XYZ onboarding wizard",
  },
  {
    name: "/status",
    usage: "/status [section]",
    description:
      "Show Cuso overview or section (brand_brain, strategy, calendar, drafts, channels, billing)",
  },
  { name: "/brand", usage: "/brand", description: "Inspect Brand Brain" },
  {
    name: "/plan",
    aliases: ["/strategy"],
    usage: "/plan",
    description: "View current marketing strategy",
  },
  {
    name: "/calendar",
    usage: "/calendar",
    description: "View upcoming publishing calendar",
  },
  {
    name: "/posts",
    aliases: ["/drafts"],
    usage: "/posts",
    description: "View scheduled posts and drafts awaiting review",
  },
  {
    name: "/channels",
    usage: "/channels",
    description: "List connected social and ad channels",
  },
  {
    name: "/connect",
    usage: "/connect [provider]",
    description:
      "Connect a social channel in your browser (x, linkedin, instagram, facebook, youtube, tiktok)",
  },
  {
    name: "/approve",
    usage: "/approve [strategyId]",
    description: "Approve the current marketing strategy draft",
  },
  {
    name: "/subscribe",
    usage: "/subscribe [tier] [month|year]",
    description:
      "Open Polar checkout in your browser to subscribe or upgrade your CMO.XYZ plan",
  },
  {
    name: "/seo",
    usage: "/seo",
    description: "Read weekly SEO audit and suggestions",
  },
  {
    name: "/competitors",
    usage: "/competitors",
    description: "Read tracked competitors and ad intel",
  },
  {
    name: "/trends",
    usage: "/trends",
    description: "View breakout trend alerts",
  },
  {
    name: "/history",
    usage: "/history [limit]",
    description: "Show recent Cuso chat messages",
  },
  {
    name: "/cusos",
    aliases: ["/projects"],
    usage: "/cusos",
    description: "List your CMO.XYZ brands",
  },
  {
    name: "/use",
    usage: "/use <number|projectId>",
    description: "Switch active CMO.XYZ brand",
  },
  {
    name: "/tools",
    usage: "/tools",
    description: "List all live CMO.XYZ MCP tools",
  },
  {
    name: "/call",
    usage: "/call <tool> [json]",
    description: "Call any cuso_* MCP tool directly",
  },
  {
    name: "/plans",
    usage: "/plans [month|year]",
    description: "View CMO.XYZ subscription plans",
  },
  {
    name: "/register",
    aliases: ["/signup"],
    usage: "/register [website] [name]",
    description:
      "Create a CMO.XYZ account (browser registration + OAuth) or add a brand",
  },
  {
    name: "/context",
    usage: "/context",
    description: "Inspect local workspace directory and @file tips",
  },
  {
    name: "/login",
    usage: "/login [--token <tok>]",
    description: "Sign in to CMO.XYZ via browser OAuth or token",
  },
  {
    name: "/logout",
    usage: "/logout",
    description: "Sign out and clear stored credentials",
  },
  { name: "/clear", usage: "/clear", description: "Clear terminal transcript" },
  { name: "/help", usage: "/help", description: "Show available commands" },
  {
    name: "/exit",
    aliases: ["/quit"],
    usage: "/exit",
    description: "Quit CMO CLI",
  },
];

export interface HarnessTurnResult {
  kind: "cuso" | "tool" | "system" | "clear" | "exit" | "init";
  title?: string;
  text: string;
  data?: unknown;
  attachments?: string[];
  toolName?: string;
}

export interface HarnessCallbacks {
  onStatus?: (message: string) => void;
  onToolStart?: (toolName: string, args: Record<string, unknown>) => void;
  onProgress?: (event: McpProgressEvent) => void;
  openUrl?: (url: string) => void;
}

export interface CmoHarnessOptions {
  mcpUrl?: string;
  token?: string;
  projectId?: string;
  cwd?: string;
  configStore?: CmoConfigStoreOptions;
  fetchImpl?: typeof fetch;
  maxChatWaitRounds?: number;
}

/** The one split of a slash command line, shared by dispatch and masking. */
export function parseSlashCommand(
  line: string,
): { cmd: string; rest: string } | null {
  const match = /^(\/\S*)(?:\s+([\s\S]*))?$/.exec(line.trim());
  if (!match?.[1]) return null;
  return { cmd: match[1].toLowerCase(), rest: match[2]?.trim() ?? "" };
}

/**
 * The line as the TUI shows it, live and in the transcript. Every argument of
 * a command that takes a secret is masked, whatever its form; such a line is
 * never kept in input history.
 */
export function redactInput(line: string): string {
  const command = parseSlashCommand(line);
  return command?.cmd === "/login" && command.rest ? "/login [redacted]" : line;
}

export function formatHelpText(): string {
  const rows = SLASH_COMMANDS.map(
    (cmd) => `  ${cmd.usage.padEnd(28)} ${cmd.description}`,
  );
  return [
    "CMO.XYZ CLI Harness — talk to Cuso or run marketing commands directly.",
    "",
    "Tips:",
    "  • Type any message to chat directly with Cuso (streams live progress).",
    "  • Attach local files in any prompt with @path/to/file.md.",
    "",
    "Commands:",
    ...rows,
  ].join("\n");
}

export class CmoHarness {
  private config: CmoConfig;
  private readonly mcpUrlOverride?: string;
  private readonly tokenOverride?: string;
  private readonly projectIdOverride?: string;
  private readonly cwd: string;
  private readonly configStore: CmoConfigStoreOptions;
  private readonly fetchImpl: typeof fetch;
  private readonly maxChatWaitRounds: number;
  readonly client: CmoMcpClient;
  private cachedCusos: CusoProjectSummary[] = [];

  private constructor(config: CmoConfig, options: CmoHarnessOptions) {
    this.config = config;
    this.mcpUrlOverride = options.mcpUrl;
    this.tokenOverride = options.token;
    this.projectIdOverride = options.projectId;
    this.cwd = options.cwd ?? process.cwd();
    this.configStore = options.configStore ?? {};
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
    this.maxChatWaitRounds = options.maxChatWaitRounds ?? 6;
    const mcpUrl = resolveMcpUrl(
      config,
      options.mcpUrl,
      options.configStore?.env,
    );
    this.client = new CmoMcpClient({
      mcpUrl,
      fetchImpl: this.fetchImpl,
      getAccessToken: () => this.getFreshAccessToken(),
    });
  }

  static async create(options: CmoHarnessOptions = {}): Promise<CmoHarness> {
    const config = await loadCmoConfig(options.configStore);
    return new CmoHarness(config, options);
  }

  get mcpUrl(): string {
    return this.client.mcpUrl;
  }

  get activeProjectId(): string | undefined {
    return this.projectIdOverride ?? this.config.activeProjectId;
  }

  get activeBusinessName(): string | undefined {
    return this.config.activeBusinessName;
  }

  get isAuthenticated(): boolean {
    return Boolean(
      resolveAccessToken(this.config, this.tokenOverride, this.configStore.env),
    );
  }

  async getFreshAccessToken(): Promise<string | null> {
    const direct = resolveAccessToken(
      this.config,
      this.tokenOverride,
      this.configStore.env,
    );
    if (!direct) return null;

    if (
      !this.tokenOverride &&
      !this.configStore.env?.CMO_TOKEN &&
      this.config.auth &&
      isTokenExpiringSoon(this.config.auth)
    ) {
      const refreshed = await refreshOAuthToken(
        this.config.auth,
        this.fetchImpl,
      ).catch(() => null);
      if (refreshed) {
        this.config = { ...this.config, auth: refreshed };
        await saveCmoConfig(this.config, this.configStore);
        return refreshed.accessToken;
      }
    }

    return direct;
  }

  async loginWithToken(token: string): Promise<CusoProjectSummary[]> {
    const trimmed = token.trim();
    if (!trimmed) throw new Error("Token cannot be empty.");
    this.config = {
      ...this.config,
      mcpUrl: this.mcpUrl,
      auth: {
        accessToken: trimmed,
        tokenType: trimmed.startsWith("cmo_agent_") ? "agent_token" : "oauth",
        mcpUrl: this.mcpUrl,
      },
    };
    await saveCmoConfig(this.config, this.configStore);
    return this.syncProjects();
  }

  async loginWithBrowser(
    callbacks: HarnessCallbacks = {},
    options: { prompt?: "create" | "login" } = {},
  ): Promise<CusoProjectSummary[]> {
    const authRecord = await runBrowserOAuthLogin({
      mcpUrl: this.mcpUrl,
      prompt: options.prompt,
      fetchImpl: this.fetchImpl,
      openUrl: callbacks.openUrl,
      onStatus: callbacks.onStatus,
    });
    this.config = {
      ...this.config,
      mcpUrl: this.mcpUrl,
      auth: authRecord,
    };
    await saveCmoConfig(this.config, this.configStore);
    return this.syncProjects(callbacks);
  }

  async registerWithBrowser(
    callbacks: HarnessCallbacks = {},
  ): Promise<CusoProjectSummary[]> {
    return this.loginWithBrowser(callbacks, { prompt: "create" });
  }

  async logout(): Promise<void> {
    await clearCmoAuth(this.configStore);
    const { auth: _removed, ...rest } = this.config;
    this.config = rest;
    this.cachedCusos = [];
  }

  async syncProjects(
    callbacks: HarnessCallbacks = {},
  ): Promise<CusoProjectSummary[]> {
    callbacks.onToolStart?.("cuso_list", {});
    const res = await this.client.callTool<{
      cusos?: CusoProjectSummary[];
    }>("cuso_list", {});
    const cusos = res.data?.cusos ?? [];
    this.cachedCusos = cusos;

    const currentId = this.activeProjectId;
    const match = currentId
      ? cusos.find((item) => item.projectId === currentId)
      : cusos[0];

    if (match) {
      this.config = {
        ...this.config,
        activeProjectId: match.projectId,
        activeBusinessName: match.businessName,
      };
      await saveCmoConfig(this.config, this.configStore);
    }

    return cusos;
  }

  async hireBrand(
    websiteUrl: string,
    businessName?: string,
    callbacks: HarnessCallbacks = {},
  ): Promise<{ projectId: string; businessName: string; websiteUrl?: string }> {
    const args: Record<string, unknown> = {
      websiteUrl: websiteUrl.trim(),
      ...(businessName?.trim() ? { businessName: businessName.trim() } : {}),
    };
    callbacks.onToolStart?.("cuso_hire", args);
    const res = await this.client.callTool<{
      projectId?: string;
      businessName?: string;
      websiteUrl?: string;
    }>("cuso_hire", args);
    const projectId = res.data?.projectId;
    if (!projectId) {
      throw new Error(
        res.text || "CMO.XYZ did not return a projectId when hiring Cuso.",
      );
    }
    const resolvedName =
      res.data?.businessName ?? businessName?.trim() ?? websiteUrl.trim();
    this.config = {
      ...this.config,
      activeProjectId: projectId,
      activeBusinessName: resolvedName,
    };
    await saveCmoConfig(this.config, this.configStore);
    return {
      projectId,
      businessName: resolvedName,
      websiteUrl: res.data?.websiteUrl,
    };
  }

  async ensureActiveProjectId(
    callbacks: HarnessCallbacks = {},
  ): Promise<string> {
    if (this.activeProjectId) return this.activeProjectId;
    const cusos = await this.syncProjects(callbacks);
    if (cusos.length === 0) {
      throw new Error(
        "No active CMO.XYZ brand found. Run `/register <website-url>` or sign in at https://app.cmo.xyz.",
      );
    }
    return cusos[0]!.projectId;
  }

  async listTools(): Promise<McpToolDefinition[]> {
    return this.client.listTools();
  }

  async selectProject(target: string): Promise<CusoProjectSummary> {
    if (this.cachedCusos.length === 0) {
      await this.syncProjects();
    }
    const trimmed = target.trim();
    const index = Number.parseInt(trimmed, 10);
    const matched =
      Number.isFinite(index) &&
      String(index) === trimmed &&
      index >= 1 &&
      index <= this.cachedCusos.length
        ? this.cachedCusos[index - 1]
        : this.cachedCusos.find(
            (item) =>
              item.projectId === trimmed ||
              item.businessName.toLowerCase() === trimmed.toLowerCase(),
          );

    if (!matched) {
      throw new Error(
        `Brand "${trimmed}" not found. Run /cusos to see available brands.`,
      );
    }

    this.config = {
      ...this.config,
      activeProjectId: matched.projectId,
      activeBusinessName: matched.businessName,
    };
    await saveCmoConfig(this.config, this.configStore);
    return matched;
  }

  async executeInput(
    rawInput: string,
    callbacks: HarnessCallbacks = {},
  ): Promise<HarnessTurnResult> {
    const trimmed = rawInput.trim();
    if (!trimmed) {
      return { kind: "system", text: "" };
    }

    if (trimmed.startsWith("/")) {
      return this.executeSlashCommand(trimmed, callbacks);
    }

    return this.chatWithCuso(trimmed, callbacks);
  }

  async chatWithCuso(
    rawMessage: string,
    callbacks: HarnessCallbacks = {},
  ): Promise<HarnessTurnResult> {
    const expanded = await expandFileMentions(rawMessage, this.cwd);
    for (const warning of expanded.warnings) {
      callbacks.onStatus?.(warning);
    }

    const projectId = await this.ensureActiveProjectId(callbacks);
    const clientMessageId = `cmo-cli-${randomUUID()}`;

    callbacks.onStatus?.("Sending message to Cuso...");
    callbacks.onToolStart?.("cuso_chat_send", { projectId });
    const sent = await this.client.callTool<{
      messageId?: string;
      mentionId?: string | null;
      createdAt?: string;
    }>("cuso_chat_send", {
      projectId,
      message: expanded.prompt,
      clientMessageId,
    });

    const mentionId = sent.data?.mentionId ?? undefined;
    const messageId = sent.data?.messageId ?? undefined;
    const sentAtMs = sent.data?.createdAt ? Date.parse(sent.data.createdAt) : 0;

    // Wait for Cuso to finish replying, streaming MCP progress updates
    let timedOut = true;
    let waitError: string | null = null;
    for (let round = 0; round < this.maxChatWaitRounds; round++) {
      callbacks.onStatus?.(
        round === 0 ? "Cuso is thinking..." : "Cuso is still working...",
      );
      const waitArgs: Record<string, unknown> = {
        projectId,
        target: "chat_reply",
        timeoutSeconds: 20,
        ...(mentionId ? { mentionId } : {}),
        ...(messageId ? { messageId } : {}),
      };
      callbacks.onToolStart?.("cuso_wait", waitArgs);
      type WaitData = {
        done?: boolean;
        reached?: boolean;
        timedOut?: boolean;
        reply?: string;
        detail?: {
          mentionStatus?: string | null;
          replyPreview?: string | null;
          errorMessage?: string | null;
        };
      };
      let waited: { data?: WaitData | null } | null = null;
      try {
        waited = await this.client.callTool<WaitData>("cuso_wait", waitArgs, {
          onProgress: (event) => {
            callbacks.onProgress?.(event);
            if (event.message) callbacks.onStatus?.(event.message);
          },
        });
      } catch {
        // Fallback when chat_reply wait is unavailable: wait on turn completion
        waited = await this.client
          .callTool<WaitData>(
            "cuso_wait",
            { projectId, target: "turn", timeoutSeconds: 20 },
            {
              onProgress: (event) => {
                callbacks.onProgress?.(event);
                if (event.message) callbacks.onStatus?.(event.message);
              },
            },
          )
          .catch(() => null);
      }

      if (waited?.data?.reply) {
        return {
          kind: "cuso",
          title: "Cuso",
          text: waited.data.reply,
          data: waited.data,
          attachments: expanded.attachments.map((a) => a.relativePath),
        };
      }

      const detail = waited?.data?.detail;
      if (detail?.mentionStatus === "failed") {
        waitError =
          detail.errorMessage || "Cuso could not answer that chat message.";
        timedOut = false;
        break;
      }

      if (waited && !waited.data?.timedOut) {
        timedOut = false;
        break;
      }
    }

    if (waitError) {
      throw new Error(waitError);
    }

    callbacks.onToolStart?.("cuso_chat_history", { projectId, limit: 10 });
    const history = await this.client.callTool<{
      messages?: ChatHistoryMessage[];
    }>("cuso_chat_history", { projectId, limit: 10 });

    const messages = history.data?.messages ?? [];
    const reply = [...messages]
      .reverse()
      .find(
        (m) =>
          m.senderRole === "cuso" &&
          m.content.trim().length > 0 &&
          (!sentAtMs || Date.parse(m.createdAt) >= sentAtMs - 2_000),
      );

    if (reply) {
      return {
        kind: "cuso",
        title: "Cuso",
        text: reply.content.trim(),
        data: reply,
        attachments: expanded.attachments.map((a) => a.relativePath),
      };
    }

    return {
      kind: "system",
      title: "Cuso",
      text: timedOut
        ? "Cuso is still working on your request. Run `/history` in a moment to read the reply."
        : "Message delivered to Cuso, but no reply text was returned yet. Run `/history` in a moment.",
      attachments: expanded.attachments.map((a) => a.relativePath),
    };
  }

  private async executeSlashCommand(
    line: string,
    callbacks: HarnessCallbacks,
  ): Promise<HarnessTurnResult> {
    const { cmd, rest } = parseSlashCommand(line) ?? { cmd: "", rest: "" };

    if (cmd === "/help" || cmd === "/?") {
      return { kind: "system", title: "Help", text: formatHelpText() };
    }
    if (cmd === "/clear") {
      return { kind: "clear", text: "" };
    }
    if (cmd === "/init") {
      const parts = rest.split(/\s+/).filter(Boolean);
      const websiteUrl = parts[0];
      const businessName = parts.slice(1).join(" ") || undefined;
      return {
        kind: "init",
        title: "Onboarding",
        text: "Opening onboarding wizard...",
        data: { websiteUrl, businessName },
      };
    }
    if (cmd === "/exit" || cmd === "/quit") {
      return { kind: "exit", text: "Goodbye." };
    }
    if (cmd === "/context") {
      return {
        kind: "system",
        title: "Local Context",
        text: await summarizeLocalWorkspace(this.cwd),
      };
    }
    if (cmd === "/logout") {
      await this.logout();
      return {
        kind: "system",
        title: "Signed out",
        text: "Cleared saved CMO.XYZ credentials.",
      };
    }
    if (cmd === "/login") {
      const tokenMatch = /^--token(?:\s+|=)(.+)$/s.exec(rest);
      if (rest && !tokenMatch?.[1])
        throw new Error("Usage: /login [--token <token>]");
      const cusos = tokenMatch?.[1]
        ? await this.loginWithToken(tokenMatch[1])
        : await this.loginWithBrowser(callbacks);
      return {
        kind: "system",
        title: "Signed in",
        text: formatCusoList(cusos, this.activeProjectId),
        data: { cusos },
      };
    }
    if (cmd === "/plans") {
      const interval = rest === "year" || rest === "yearly" ? "year" : "month";
      callbacks.onToolStart?.("cuso_plans", { billingInterval: interval });
      const res = await this.client.callTool("cuso_plans", {
        billingInterval: interval,
      });
      return {
        kind: "tool",
        toolName: "cuso_plans",
        title: `Plans (${interval})`,
        text: formatPlans(res.data ?? res.text),
        data: res.data,
      };
    }
    if (cmd === "/tools") {
      const tools = await this.listTools();
      return {
        kind: "tool",
        toolName: "tools/list",
        title: "CMO.XYZ MCP Tools",
        text: formatToolsList(tools),
        data: tools,
      };
    }
    if (cmd === "/cusos" || cmd === "/projects") {
      const cusos = await this.syncProjects(callbacks);
      return {
        kind: "tool",
        toolName: "cuso_list",
        title: "Brands",
        text: formatCusoList(cusos, this.activeProjectId),
        data: { cusos },
      };
    }
    if (cmd === "/use") {
      if (!rest) {
        return {
          kind: "system",
          text: "Usage: /use <number-or-projectId>. Run /cusos to list brands.",
        };
      }
      const chosen = await this.selectProject(rest);
      return {
        kind: "system",
        title: "Active Brand",
        text: `Switched to ${chosen.businessName} (${chosen.projectId}).`,
        data: chosen,
      };
    }
    if (cmd === "/register" || cmd === "/signup") {
      const parts = rest.split(/\s+/).filter(Boolean);
      const websiteUrl = parts[0];
      const businessName = parts.slice(1).join(" ") || undefined;
      if (!websiteUrl) {
        const cusos = await this.registerWithBrowser(callbacks);
        const text =
          cusos.length > 0
            ? formatCusoList(cusos, this.activeProjectId)
            : "Account connected to CMO.XYZ!\nNext: run /register <website-url> [brand-name] to create your first Cuso, or finish setup at https://app.cmo.xyz.";
        return {
          kind: "system",
          title: "Registered & Connected",
          text,
          data: {
            authenticated: true,
            activeProjectId: this.activeProjectId,
            cusos,
          },
        };
      }
      if (!this.isAuthenticated) {
        await this.registerWithBrowser(callbacks);
      }
      const args: Record<string, unknown> = {
        websiteUrl,
        ...(businessName ? { businessName } : {}),
      };
      callbacks.onToolStart?.("cuso_register", args);
      const res = await this.client.callTool("cuso_register", args);
      await this.syncProjects(callbacks).catch(() => undefined);
      return {
        kind: "tool",
        toolName: "cuso_register",
        title: "Cuso Registration",
        text: formatJsonCompact(res.data ?? res.text),
        data: res.data,
      };
    }
    if (cmd === "/call") {
      const firstSpace = rest.indexOf(" ");
      const toolName = firstSpace === -1 ? rest : rest.slice(0, firstSpace);
      const rawJson =
        firstSpace === -1 ? "" : rest.slice(firstSpace + 1).trim();
      if (!toolName) {
        return {
          kind: "system",
          text: 'Usage: /call <tool_name> [{"arg":"value"}]',
        };
      }
      let parsedArgs: Record<string, unknown> = {};
      if (rawJson) {
        try {
          const parsed = JSON.parse(rawJson) as unknown;
          if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
            throw new Error("Arguments must be a JSON object.");
          }
          parsedArgs = parsed as Record<string, unknown>;
        } catch (err) {
          throw new Error(
            `Invalid JSON arguments: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }
      if (
        toolName !== "cuso_plans" &&
        toolName !== "cuso_list" &&
        toolName !== "cuso_register" &&
        toolName !== "cuso_skills_read" &&
        !("projectId" in parsedArgs) &&
        this.activeProjectId
      ) {
        parsedArgs = { projectId: this.activeProjectId, ...parsedArgs };
      }
      callbacks.onToolStart?.(toolName, parsedArgs);
      const res = await this.client.callTool(toolName, parsedArgs, {
        onProgress: callbacks.onProgress,
      });
      return {
        kind: "tool",
        toolName,
        title: toolName,
        text: formatJsonCompact(res.data ?? res.text),
        data: res.data,
      };
    }

    // Project-scoped shortcuts
    const statusShortcuts: Record<string, string> = {
      "/status": rest || "overview",
      "/brand": "brand_brain",
      "/plan": "strategy",
      "/strategy": "strategy",
      "/calendar": "calendar",
      "/posts": "drafts",
      "/drafts": "drafts",
      "/channels": "channels",
      "/accounts": "channels",
      "/billing": "billing",
      "/reports": "reports",
    };

    if (cmd in statusShortcuts) {
      const section = statusShortcuts[cmd]!;
      const projectId = await this.ensureActiveProjectId(callbacks);
      callbacks.onToolStart?.("cuso_get_status", { projectId, section });
      const res = await this.client.callTool("cuso_get_status", {
        projectId,
        section,
      });
      return {
        kind: "tool",
        toolName: "cuso_get_status",
        title: `Status · ${section}`,
        text: formatStatusSummary(section, res.data ?? res.text),
        data: res.data,
      };
    }

    if (cmd === "/connect") {
      const projectId = await this.ensureActiveProjectId(callbacks);
      const rawProvider = rest.split(/\s+/)[0]?.toLowerCase() ?? "";
      const providerAliases: Record<string, string> = {
        x: "x",
        twitter: "x",
        linkedin: "linkedin",
        li: "linkedin",
        instagram: "instagram",
        ig: "instagram",
        facebook: "facebook",
        fb: "facebook",
        youtube: "youtube",
        yt: "youtube",
        tiktok: "tiktok",
        tt: "tiktok",
      };
      const provider = providerAliases[rawProvider];
      if (!provider) {
        callbacks.onToolStart?.("cuso_get_status", {
          projectId,
          section: "channels",
        });
        const statusRes = await this.client.callTool("cuso_get_status", {
          projectId,
          section: "channels",
        });
        return {
          kind: "tool",
          toolName: "cuso_get_status",
          title: "Connect a Channel",
          text: [
            "Usage: /connect <x|linkedin|instagram|facebook|youtube|tiktok>",
            "",
            formatStatusSummary("channels", statusRes.data ?? statusRes.text),
          ].join("\n"),
          data: statusRes.data,
        };
      }
      callbacks.onToolStart?.("cuso_connect_channel", {
        projectId,
        provider,
        action: "connect",
      });
      const res = await this.client.callTool<{
        connectUrl?: string;
        provider?: string;
        instructions?: string;
      }>("cuso_connect_channel", {
        projectId,
        provider,
        action: "connect",
      });
      const connectUrl = res.data?.connectUrl;
      if (connectUrl) {
        callbacks.openUrl?.(connectUrl);
      }
      return {
        kind: "tool",
        toolName: "cuso_connect_channel",
        title: `Connect ${provider}`,
        text: connectUrl
          ? [
              `Connect ${provider} in your browser:`,
              connectUrl,
              "",
              "Once authorized, run /channels to verify.",
            ].join("\n")
          : formatJsonCompact(res.data ?? res.text),
        data: res.data,
      };
    }

    if (cmd === "/approve") {
      const projectId = await this.ensureActiveProjectId(callbacks);
      let strategyId = rest.split(/\s+/)[0] || "";
      if (!strategyId) {
        callbacks.onToolStart?.("cuso_get_status", {
          projectId,
          section: "strategy",
        });
        const statusRes = await this.client.callTool<{
          strategy?: { id?: string; approvedAt?: string | null } | null;
        }>("cuso_get_status", {
          projectId,
          section: "strategy",
        });
        const strategy = statusRes.data?.strategy;
        if (!strategy?.id) {
          return {
            kind: "system",
            title: "Strategy Approval",
            text: "No marketing strategy draft found yet. Run /plan to check status.",
          };
        }
        if (strategy.approvedAt) {
          return {
            kind: "system",
            title: "Strategy Approval",
            text: `Current strategy (${strategy.id}) is already approved.`,
            data: strategy,
          };
        }
        strategyId = strategy.id;
      }
      callbacks.onToolStart?.("cuso_strategy_approve", {
        projectId,
        strategyId,
        confirmDirect: true,
      });
      const res = await this.client.callTool<{
        status?: string;
        strategyId?: string;
        approvalUrl?: string;
        nextAction?: string;
      }>("cuso_strategy_approve", {
        projectId,
        strategyId,
        confirmDirect: true,
      });
      if (res.data?.status === "approved") {
        return {
          kind: "tool",
          toolName: "cuso_strategy_approve",
          title: "Strategy Approved",
          text:
            res.data.nextAction ??
            `Strategy ${strategyId} approved. Production starts automatically once subscribed.`,
          data: res.data,
        };
      }
      const approvalUrl = res.data?.approvalUrl;
      if (approvalUrl) {
        callbacks.openUrl?.(approvalUrl);
      }
      return {
        kind: "tool",
        toolName: "cuso_strategy_approve",
        title: "Approve Strategy",
        text: approvalUrl
          ? [
              "Review and approve your strategy in your browser:",
              approvalUrl,
            ].join("\n")
          : formatJsonCompact(res.data ?? res.text),
        data: res.data,
      };
    }

    if (cmd === "/subscribe") {
      const projectId = await this.ensureActiveProjectId(callbacks);
      const tokens = rest
        .split(/\s+/)
        .map((token) => token.trim().toLowerCase())
        .filter(Boolean);
      let billingInterval: "month" | "year" = "month";
      let planTier: string | undefined;
      for (const token of tokens) {
        if (token === "year" || token === "yearly" || token === "annual") {
          billingInterval = "year";
        } else if (token === "month" || token === "monthly") {
          billingInterval = "month";
        } else if (!planTier) {
          planTier = token;
        }
      }
      const args: Record<string, unknown> = {
        projectId,
        billingInterval,
        ...(planTier ? { planTier } : {}),
      };
      callbacks.onToolStart?.("cuso_get_checkout_link", args);
      const res = await this.client.callTool<{
        checkoutUrl?: string;
        planTier?: string | null;
        billingInterval?: string;
      }>("cuso_get_checkout_link", args);
      const checkoutUrl = res.data?.checkoutUrl;
      if (checkoutUrl) {
        callbacks.openUrl?.(checkoutUrl);
      }
      return {
        kind: "tool",
        toolName: "cuso_get_checkout_link",
        title: "Subscribe",
        text: checkoutUrl
          ? [
              `Complete your CMO.XYZ subscription (${planTier ?? "choose plan"}, ${billingInterval}ly) in your browser:`,
              checkoutUrl,
              "",
              "After checkout finishes, run /status billing to confirm activation.",
            ].join("\n")
          : formatJsonCompact(res.data ?? res.text),
        data: res.data,
      };
    }

    if (cmd === "/seo") {
      const projectId = await this.ensureActiveProjectId(callbacks);
      callbacks.onToolStart?.("cuso_seo_read", { projectId });
      const res = await this.client.callTool("cuso_seo_read", { projectId });
      return {
        kind: "tool",
        toolName: "cuso_seo_read",
        title: "SEO Audit",
        text: formatSeoSummary(res.data ?? res.text),
        data: res.data,
      };
    }

    if (cmd === "/competitors") {
      const projectId = await this.ensureActiveProjectId(callbacks);
      callbacks.onToolStart?.("cuso_competitors_read", { projectId });
      const res = await this.client.callTool("cuso_competitors_read", {
        projectId,
      });
      return {
        kind: "tool",
        toolName: "cuso_competitors_read",
        title: "Competitors",
        text: formatCompetitorsSummary(res.data ?? res.text),
        data: res.data,
      };
    }

    if (cmd === "/trends") {
      const projectId = await this.ensureActiveProjectId(callbacks);
      callbacks.onToolStart?.("cuso_trends_breakouts", { projectId });
      const res = await this.client.callTool("cuso_trends_breakouts", {
        projectId,
      });
      return {
        kind: "tool",
        toolName: "cuso_trends_breakouts",
        title: "Breakout Trends",
        text: formatTrendsSummary(res.data ?? res.text),
        data: res.data,
      };
    }

    if (cmd === "/history" || cmd === "/chat") {
      const projectId = await this.ensureActiveProjectId(callbacks);
      const parsedLimit = Number.parseInt(rest, 10);
      const limit =
        Number.isFinite(parsedLimit) && parsedLimit >= 1 && parsedLimit <= 50
          ? parsedLimit
          : 15;
      callbacks.onToolStart?.("cuso_chat_history", { projectId, limit });
      const res = await this.client.callTool<{
        messages?: ChatHistoryMessage[];
      }>("cuso_chat_history", { projectId, limit });
      return {
        kind: "tool",
        toolName: "cuso_chat_history",
        title: "Recent Chat History",
        text: formatChatHistory(res.data?.messages ?? []),
        data: res.data,
      };
    }

    return {
      kind: "system",
      text: `Unknown command "${cmd}". Type /help to see available commands.`,
    };
  }
}
