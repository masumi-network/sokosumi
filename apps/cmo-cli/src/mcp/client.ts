export interface McpToolDefinition {
  name: string;
  title?: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
}

export interface McpProgressEvent {
  progressToken?: string | number;
  progress?: number;
  total?: number;
  message?: string;
}

export interface McpToolCallResult<T = unknown> {
  raw: Record<string, unknown>;
  isError: boolean;
  text: string;
  data: T | null;
}

export interface McpChallenge {
  resourceMetadataUrl?: string;
  scope?: string;
  error?: string;
}

export class McpAuthError extends Error {
  readonly status: number;
  readonly challenge: McpChallenge;

  constructor(message: string, status: number, challenge: McpChallenge = {}) {
    super(message);
    this.name = "McpAuthError";
    this.status = status;
    this.challenge = challenge;
  }
}

export class McpToolError extends Error {
  readonly toolName: string;
  readonly payload: unknown;

  constructor(toolName: string, message: string, payload?: unknown) {
    super(message);
    this.name = "McpToolError";
    this.toolName = toolName;
    this.payload = payload;
  }
}

export function parseWwwAuthenticate(header: string | null): McpChallenge {
  if (!header) return {};
  const out: McpChallenge = {};
  const rx = /([a-z_]+)="([^"]*)"/gi;
  let match: RegExpExecArray | null = rx.exec(header);
  while (match !== null) {
    const key = match[1]?.toLowerCase();
    const val = match[2];
    if (key === "resource_metadata" && val) out.resourceMetadataUrl = val;
    if (key === "scope" && val) out.scope = val;
    if (key === "error" && val) out.error = val;
    match = rx.exec(header);
  }
  return out;
}

interface JsonRpcResponse {
  jsonrpc?: string;
  id?: string | number | null;
  result?: Record<string, unknown>;
  error?: { code?: number; message?: string; data?: unknown };
  method?: string;
  params?: Record<string, unknown>;
}

export interface CmoMcpClientOptions {
  mcpUrl: string;
  getAccessToken?: () => Promise<string | null> | string | null;
  fetchImpl?: typeof fetch;
  clientVersion?: string;
}

/**
 * Stateless Streamable HTTP MCP client for `https://api.sokosumi.com/mcp/cmo`.
 * Supports both JSON and SSE responses (`notifications/progress` from `cuso_wait`).
 */
export class CmoMcpClient {
  readonly mcpUrl: string;
  private readonly getAccessToken?: () =>
    | Promise<string | null>
    | string
    | null;
  private readonly fetchImpl: typeof fetch;
  private readonly clientVersion: string;
  private nextId = 1;

  constructor(options: CmoMcpClientOptions) {
    this.mcpUrl = options.mcpUrl.replace(/\/+$/, "");
    this.getAccessToken = options.getAccessToken;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
    this.clientVersion = options.clientVersion ?? "0.1.0";
  }

  async initialize(): Promise<Record<string, unknown>> {
    return this.request("initialize", {
      protocolVersion: "2025-03-26",
      capabilities: {},
      clientInfo: {
        name: "cmo-cli",
        version: this.clientVersion,
      },
    });
  }

  async listTools(): Promise<McpToolDefinition[]> {
    const result = await this.request("tools/list", {});
    const tools = result.tools;
    if (!Array.isArray(tools)) return [];
    return tools.filter(
      (item): item is McpToolDefinition =>
        typeof item === "object" &&
        item !== null &&
        typeof (item as { name?: unknown }).name === "string",
    );
  }

  async callTool<T = unknown>(
    name: string,
    args: Record<string, unknown> = {},
    options: {
      onProgress?: (event: McpProgressEvent) => void;
      signal?: AbortSignal;
    } = {},
  ): Promise<McpToolCallResult<T>> {
    const progressToken = options.onProgress
      ? `cmo-cli-${Date.now()}-${this.nextId}`
      : undefined;

    const params: Record<string, unknown> = {
      name,
      arguments: args,
      ...(progressToken ? { _meta: { progressToken } } : {}),
    };

    return this.request("tools/call", params, options, (result) =>
      readToolResult<T>(name, result),
    );
  }

  /**
   * Sends one request with a fresh token and reads its result. Every error
   * either step throws loses that token: the server may echo it back.
   */
  private async request<R = Record<string, unknown>>(
    method: string,
    params: Record<string, unknown>,
    options: {
      onProgress?: (event: McpProgressEvent) => void;
      signal?: AbortSignal;
    } = {},
    read: (result: Record<string, unknown>) => R = (result) => result as R,
  ): Promise<R> {
    const token = this.getAccessToken ? await this.getAccessToken() : null;
    try {
      return read(await this.send(method, params, token, options));
    } catch (error) {
      // Only an error that carries the token is touched, so an abort stays as thrown.
      if (token && error instanceof Error && error.message.includes(token)) {
        const message = error.message.replaceAll(token, "[redacted]");
        // A DOMException's message is a read-only getter: replace that error instead.
        if (!Object.getOwnPropertyDescriptor(error, "message")?.writable)
          throw Object.assign(new Error(message), { name: error.name });
        error.message = message;
      }
      throw error;
    }
  }

  private async send(
    method: string,
    params: Record<string, unknown>,
    token: string | null,
    options: {
      onProgress?: (event: McpProgressEvent) => void;
      signal?: AbortSignal;
    },
  ): Promise<Record<string, unknown>> {
    const id = this.nextId++;
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": "2025-03-26",
    };
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }

    const res = await this.fetchImpl(this.mcpUrl, {
      method: "POST",
      headers,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id,
        method,
        params,
      }),
      signal: options.signal,
    });

    if (res.status === 401 || res.status === 403) {
      const challenge = parseWwwAuthenticate(
        res.headers.get("www-authenticate"),
      );
      const bodyText = await res.text().catch(() => "");
      let message =
        res.status === 401
          ? "Authentication required. Run `cmo login` to sign in to CMO.XYZ."
          : "Access forbidden. Run `cmo login` to re-authenticate with CMO.XYZ.";
      try {
        const parsed = JSON.parse(bodyText) as {
          error?: { message?: string };
          message?: string;
        };
        if (parsed.error?.message) message = parsed.error.message;
        else if (parsed.message) message = parsed.message;
      } catch {
        if (bodyText.trim()) message = bodyText.trim();
      }
      throw new McpAuthError(message, res.status, challenge);
    }

    const contentType = (res.headers.get("content-type") ?? "").toLowerCase();
    if (!res.ok) {
      const bodyText = await res.text().catch(() => "");
      throw new Error(
        `CMO MCP request failed (${res.status}): ${bodyText || res.statusText}`,
      );
    }

    if (contentType.includes("text/event-stream")) {
      return this.readSseResponse(res, id, options.onProgress);
    }

    const payload = (await res.json()) as JsonRpcResponse;
    if (payload.error) {
      throw new Error(
        payload.error.message ||
          `MCP error (${payload.error.code ?? "unknown"})`,
      );
    }
    return payload.result ?? {};
  }

  private async readSseResponse(
    res: Response,
    expectedId: number,
    onProgress?: (event: McpProgressEvent) => void,
  ): Promise<Record<string, unknown>> {
    const reader = res.body?.getReader();
    if (!reader) {
      throw new Error("Empty SSE stream from CMO MCP server");
    }

    const decoder = new TextDecoder();
    let buffer = "";
    let finalResult: Record<string, unknown> | null = null;

    const processEventBlock = (block: string) => {
      const dataLines: string[] = [];
      for (const line of block.split(/\r?\n/)) {
        if (line.startsWith("data:")) {
          dataLines.push(line.slice(5).trimStart());
        }
      }
      if (dataLines.length === 0) return;
      const raw = dataLines.join("\n").trim();
      if (!raw || raw === "[DONE]") return;

      let msg: JsonRpcResponse;
      try {
        msg = JSON.parse(raw) as JsonRpcResponse;
      } catch {
        return;
      }

      if (msg.method === "notifications/progress" && msg.params && onProgress) {
        onProgress({
          progressToken: msg.params.progressToken as
            | string
            | number
            | undefined,
          progress:
            typeof msg.params.progress === "number"
              ? msg.params.progress
              : undefined,
          total:
            typeof msg.params.total === "number" ? msg.params.total : undefined,
          message:
            typeof msg.params.message === "string"
              ? msg.params.message
              : undefined,
        });
        return;
      }

      if (msg.id === expectedId) {
        if (msg.error) {
          throw new Error(
            msg.error.message || `MCP error (${msg.error.code ?? "unknown"})`,
          );
        }
        finalResult = msg.result ?? {};
      }
    };

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let boundary = buffer.indexOf("\n\n");
      while (boundary !== -1) {
        const block = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        processEventBlock(block);
        boundary = buffer.indexOf("\n\n");
      }
    }

    if (buffer.trim().length > 0) {
      processEventBlock(buffer);
    }

    if (finalResult === null) {
      throw new Error("MCP SSE stream closed before returning a result");
    }
    return finalResult;
  }
}

function readToolResult<T>(
  name: string,
  result: Record<string, unknown>,
): McpToolCallResult<T> {
  const isError = Boolean(result.isError);
  const content = Array.isArray(result.content) ? result.content : [];
  const textParts: string[] = [];
  for (const block of content) {
    if (
      typeof block === "object" &&
      block !== null &&
      (block as { type?: unknown }).type === "text" &&
      typeof (block as { text?: unknown }).text === "string"
    ) {
      textParts.push((block as { text: string }).text);
    }
  }
  const text = textParts.join("\n").trim();

  let data: T | null = null;
  if (
    result.structuredContent !== undefined &&
    result.structuredContent !== null
  ) {
    data = result.structuredContent as T;
  } else if (text.startsWith("{") || text.startsWith("[")) {
    try {
      data = JSON.parse(text) as T;
    } catch {
      data = null;
    }
  }

  if (isError) {
    const message =
      (data &&
      typeof data === "object" &&
      "message" in data &&
      typeof (data as { message?: unknown }).message === "string"
        ? (data as { message: string }).message
        : null) ||
      text ||
      `Tool ${name} failed`;
    throw new McpToolError(name, message, data ?? text);
  }

  return { raw: result, isError, text, data };
}
