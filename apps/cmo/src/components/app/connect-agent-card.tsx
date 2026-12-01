"use client";

import { useRef, useState } from "react";
import { useTimeout } from "../../hooks/effects/use-timeout";
import { AGENT_NAME } from "../../lib/agent";
import {
  buildMcpStarterPrompt,
  CMO_MCP_ENDPOINT,
  CMO_MCP_GUIDE_URL,
  MCP_CLIENT_CONFIGS,
  type McpClientId,
} from "../../lib/mcp-connect";

type CopyKey = "url" | "snippet" | "prompt";

const COPIED_STATUS: Record<CopyKey, string> = {
  url: "Endpoint URL copied.",
  snippet: "Setup snippet copied.",
  prompt: "Starter prompt copied.",
};

async function writeClipboard(text: string): Promise<boolean> {
  if (
    typeof navigator !== "undefined" &&
    navigator.clipboard &&
    typeof navigator.clipboard.writeText === "function"
  ) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to execCommand fallback.
    }
  }
  if (typeof document === "undefined") return false;
  const helper = document.createElement("textarea");
  helper.value = text;
  helper.setAttribute("readonly", "");
  helper.className = "sr-only";
  document.body.appendChild(helper);
  helper.select();
  helper.setSelectionRange(0, text.length);
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch {
    ok = false;
  }
  helper.remove();
  return ok;
}

/**
 * Settings card for connecting Claude, Cursor, Codex, OpenClaw, or any
 * MCP-compatible agent to the owner's Cuso account over https://mcp.cmo.xyz.
 */
export function ConnectAgentCard({
  businessName,
}: {
  businessName?: string | null;
}) {
  const [selectedClient, setSelectedClient] =
    useState<McpClientId>("claude-code");
  const [copiedKey, setCopiedKey] = useState<CopyKey | null>(null);
  const [copySeq, setCopySeq] = useState(0);
  const tabRefs = useRef<Record<string, HTMLButtonElement | null>>({});

  useTimeout(
    () => {
      setCopiedKey(null);
    },
    copiedKey ? 2000 : null,
    copySeq,
  );

  const activeConfig =
    MCP_CLIENT_CONFIGS.find((config) => config.id === selectedClient) ??
    MCP_CLIENT_CONFIGS[0];
  const starterPrompt = buildMcpStarterPrompt(businessName);

  async function handleCopy(key: CopyKey, text: string) {
    const ok = await writeClipboard(text);
    if (!ok) return;
    setCopiedKey(key);
    setCopySeq((seq) => seq + 1);
  }

  function handleTabKeyDown(
    event: React.KeyboardEvent<HTMLButtonElement>,
    index: number,
  ) {
    let nextIndex: number | null = null;
    if (event.key === "ArrowRight") {
      nextIndex = (index + 1) % MCP_CLIENT_CONFIGS.length;
    } else if (event.key === "ArrowLeft") {
      nextIndex =
        (index - 1 + MCP_CLIENT_CONFIGS.length) % MCP_CLIENT_CONFIGS.length;
    } else if (event.key === "Home") {
      nextIndex = 0;
    } else if (event.key === "End") {
      nextIndex = MCP_CLIENT_CONFIGS.length - 1;
    }
    if (nextIndex === null) return;
    event.preventDefault();
    const nextConfig = MCP_CLIENT_CONFIGS[nextIndex];
    if (!nextConfig) return;
    setSelectedClient(nextConfig.id);
    tabRefs.current[nextConfig.id]?.focus();
  }

  return (
    <section className="card mcp-card">
      <h3>Connect your agent</h3>
      <p className="muted">
        Connect Claude, Cursor, Codex, OpenClaw, or any MCP-compatible agent to
        your {AGENT_NAME} account via {CMO_MCP_ENDPOINT}. Sign in with OAuth
        when prompted; {AGENT_NAME}'s built-in playbooks load automatically, and
        publishing or strategy approvals still require your signed confirmation.
      </p>

      <div className="mcp-row">
        <div className="mcp-row-text">
          <span className="note">MCP server</span>
          <code className="mcp-endpoint">{CMO_MCP_ENDPOINT}</code>
        </div>
        <button
          type="button"
          className="button button-secondary button-small"
          onClick={() => void handleCopy("url", CMO_MCP_ENDPOINT)}
        >
          {copiedKey === "url" ? "Copied" : "Copy URL"}
        </button>
      </div>

      <div className="mcp-tabs" role="tablist" aria-label="MCP client setup">
        {MCP_CLIENT_CONFIGS.map((config, index) => {
          const selected = config.id === activeConfig.id;
          return (
            <button
              key={config.id}
              ref={(el) => {
                tabRefs.current[config.id] = el;
              }}
              type="button"
              role="tab"
              id={`mcp-tab-${config.id}`}
              aria-selected={selected}
              aria-controls={`mcp-panel-${config.id}`}
              tabIndex={selected ? 0 : -1}
              className="button button-secondary button-small"
              onClick={() => setSelectedClient(config.id)}
              onKeyDown={(event) => handleTabKeyDown(event, index)}
            >
              {config.label}
            </button>
          );
        })}
      </div>

      <div
        className="mcp-panel"
        role="tabpanel"
        id={`mcp-panel-${activeConfig.id}`}
        aria-labelledby={`mcp-tab-${activeConfig.id}`}
      >
        <div className="mcp-panel-head">
          <span className="note">{activeConfig.hint}</span>
          <button
            type="button"
            className="button button-secondary button-small"
            onClick={() => void handleCopy("snippet", activeConfig.snippet)}
          >
            {copiedKey === "snippet" ? "Copied" : activeConfig.copyLabel}
          </button>
        </div>
        <pre className="mcp-code">
          <code>{activeConfig.snippet}</code>
        </pre>
      </div>

      <div className="mcp-prompt">
        <div className="mcp-panel-head">
          <span className="note">Starter prompt</span>
          <button
            type="button"
            className="button button-secondary button-small"
            onClick={() => void handleCopy("prompt", starterPrompt)}
          >
            {copiedKey === "prompt" ? "Copied" : "Copy prompt"}
          </button>
        </div>
        <p className="mcp-prompt-text">{starterPrompt}</p>
      </div>

      <div className="mcp-foot">
        <a
          className="mcp-guide-link"
          href={CMO_MCP_GUIDE_URL}
          target="_blank"
          rel="noopener noreferrer"
        >
          Open setup guide
        </a>
        <span className="sr-only" aria-live="polite">
          {copiedKey ? COPIED_STATUS[copiedKey] : ""}
        </span>
      </div>
    </section>
  );
}
