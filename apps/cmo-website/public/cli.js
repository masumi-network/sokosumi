(() => {
  const INSTALL_METHODS = {
    npx: {
      command: "npx @cmo-xyz/cli",
      meta: "Node 20+ · Zero install",
    },
    npm: {
      command: "npm install -g @cmo-xyz/cli && cmo",
      meta: "Global binary",
    },
    pnpm: {
      command: "pnpm add -g @cmo-xyz/cli && cmo",
      meta: "Global binary",
    },
    mcp: {
      command: "claude mcp add --transport http cmo https://mcp.cmo.xyz",
      meta: "Streamable HTTP MCP",
    },
  };

  const TERMINAL_SCENES = {
    release: {
      title: "cmo — ~/acme-app",
      brand: "acme.com",
      connected: true,
      prompt: "Turn @release-v2.4.md into 2 X posts and a LinkedIn launch post",
      copy: 'cmo -p "Turn @release-v2.4.md into 2 X posts and a LinkedIn launch post"',
      lines: [
        {
          segments: [
            { cls: "cli-t-cyan", text: "> You" },
            { cls: "cli-t-muted", text: "  (attached: release-v2.4.md)" },
          ],
        },
        { text: "  Turn @release-v2.4.md into 2 X posts and a LinkedIn launch post" },
        { text: "" },
        { cls: "cli-t-iris", text: "● Cuso" },
        { text: "  Read release-v2.4.md and matched your Brand Brain voice." },
        { text: "  Queued 3 drafts for Tuesday (nothing posts without your OK):" },
        {
          cls: "cli-t-bold",
          text: "   1. [X thread]  How we cut cold-start latency from 1.8s to 190ms",
        },
        {
          cls: "cli-t-bold",
          text: "   2. [X graphic] Before/after benchmark card from your release notes",
        },
        {
          cls: "cli-t-bold",
          text: "   3. [LinkedIn]  Why we rewrote our sync engine instead of adding a cache",
        },
        { text: "" },
        {
          cls: "cli-t-green",
          text: "  ✓ Saved to calendar · run /posts to review or approve",
        },
      ],
    },
    register: {
      title: "cmo — ~/new-startup",
      brand: "linear-shop.com",
      connected: true,
      prompt: "/register https://linear-shop.com",
      copy: "cmo register https://linear-shop.com",
      lines: [
        { cls: "cli-t-cyan", text: "> You" },
        { text: "  /register https://linear-shop.com" },
        { text: "" },
        {
          cls: "cli-t-muted",
          text: "● Opening browser to create your CMO.XYZ account and connect this terminal...",
        },
        {
          cls: "cli-t-green",
          text: "● Registered & Connected",
        },
        {
          text: "  OAuth 2.1 PKCE token saved · brand linear-shop.com created",
        },
        { text: "" },
        { cls: "cli-t-iris", text: "● Cuso" },
        {
          text: "  Reading linear-shop.com now — capturing your homepage, positioning, and",
        },
        {
          text: "  competitors. Run /brand in ~60s to review your Brand Brain.",
        },
      ],
    },
    seo: {
      title: "cmo — ~/acme-app",
      brand: "acme.com",
      connected: true,
      prompt: "/seo",
      copy: "cmo seo",
      lines: [
        { cls: "cli-t-cyan", text: "> You" },
        { text: "  /seo" },
        { text: "" },
        { cls: "cli-t-green", text: "● SEO Audit" },
        { cls: "cli-t-bold", text: "  Website:  https://acme.com" },
        { text: "  Audit:    34/38 passed · 4 issues · audited 2026-12-04" },
        { text: "" },
        { cls: "cli-t-muted", text: "  Findings:" },
        {
          text: "  • [high] /pricing missing FAQ structured data for AI search citations",
        },
        {
          text: "  • [med]  Ranking #7 for 'automated b2b content calendar' — brief drafted",
        },
        {
          text: "  • [med]  2 rival pricing changes spotted this week (run /competitors)",
        },
      ],
    },
    json: {
      title: "cmo — script / CI pipe",
      brand: "acme.com",
      connected: true,
      prompt: "cmo drafts --json | jq '.items[] | {channel, scheduledFor}'",
      copy: "cmo drafts --json",
      lines: [
        { cls: "cli-t-muted", text: "$ cmo drafts --json" },
        { text: "{" },
        { text: '  "businessName": "acme.com",' },
        { text: '  "awaitingApproval": 2,' },
        { text: '  "items": [' },
        {
          cls: "cli-t-bold",
          text: '    { "channel": "linkedin", "scheduledFor": "Tue 09:30", "status": "needs_approval" },',
        },
        {
          text: '    { "channel": "x", "scheduledFor": "Tue 14:00", "status": "needs_approval" }',
        },
        { text: "  ]" },
        { text: "}" },
      ],
    },
  };

  const MCP_SNIPPETS = {
    claude: "claude mcp add --transport http cmo https://mcp.cmo.xyz",
    json: JSON.stringify(
      {
        mcpServers: {
          cmo: {
            url: "https://mcp.cmo.xyz",
            transport: "http",
          },
        },
      },
      null,
      2,
    ),
    curl: 'cmo register\ncmo tools\ncmo call cuso_get_status --input \'{"section":"overview"}\'',
  };

  async function copyText(text, btn, idleLabel) {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
      }
    } catch {
      // Fallback ignored in headless/non-secure contexts
    }
    if (!btn) return;
    btn.classList.add("is-copied");
    const labelEl = btn.querySelector("[data-copy-label]");
    if (labelEl) {
      labelEl.textContent = "Copied";
    } else if (idleLabel) {
      btn.textContent = "Copied";
    }
    window.setTimeout(() => {
      btn.classList.remove("is-copied");
      if (labelEl) {
        labelEl.textContent = idleLabel || "Copy";
      } else if (idleLabel) {
        btn.textContent = idleLabel;
      }
    }, 1600);
  }

  // 1. Install switcher
  const installTabs = Array.from(document.querySelectorAll("[data-install-tab]"));
  const installCode = document.querySelector("[data-install-code]");
  const installMeta = document.querySelector("[data-install-meta]");
  const installCopyBtn = document.querySelector("[data-install-copy]");
  let activeInstallKey = "npx";

  function applyInstall(key) {
    const spec = INSTALL_METHODS[key] || INSTALL_METHODS.npx;
    activeInstallKey = key;
    installTabs.forEach((tab) => {
      const selected = tab.dataset.installTab === key;
      tab.setAttribute("aria-selected", selected ? "true" : "false");
    });
    if (installCode) installCode.textContent = spec.command;
    if (installMeta) installMeta.textContent = spec.meta;
  }

  installTabs.forEach((tab) => {
    tab.addEventListener("click", () => {
      applyInstall(tab.dataset.installTab || "npx");
    });
  });

  if (installCopyBtn) {
    installCopyBtn.addEventListener("click", () => {
      const spec = INSTALL_METHODS[activeInstallKey] || INSTALL_METHODS.npx;
      copyText(spec.command, installCopyBtn, "Copy");
    });
  }

  // 2. Hero terminal showcase
  const termTabs = Array.from(document.querySelectorAll("[data-term-tab]"));
  const termTitle = document.querySelector("[data-term-title]");
  const termBrand = document.querySelector("[data-term-brand]");
  const termConn = document.querySelector("[data-term-conn]");
  const termLines = document.querySelector("[data-term-lines]");
  const termPrompt = document.querySelector("[data-term-prompt]");
  const termCopyBtn = document.querySelector("[data-term-copy]");
  let activeSceneKey = "release";

  function applyScene(key) {
    const scene = TERMINAL_SCENES[key] || TERMINAL_SCENES.release;
    activeSceneKey = key;
    termTabs.forEach((tab) => {
      const selected = tab.dataset.termTab === key;
      tab.setAttribute("aria-selected", selected ? "true" : "false");
    });
    if (termTitle) termTitle.textContent = scene.title;
    if (termBrand) termBrand.textContent = scene.brand;
    if (termConn) {
      termConn.textContent = scene.connected ? "● connected" : "○ signed out";
      termConn.className = scene.connected ? "cli-t-green" : "cli-t-yellow";
    }
    if (termPrompt) termPrompt.textContent = scene.prompt;
    if (termLines) {
      termLines.textContent = "";
      scene.lines.forEach((line, idx) => {
        if (idx > 0) termLines.append("\n");
        if (Array.isArray(line.segments)) {
          line.segments.forEach((seg) => {
            if (seg.cls) {
              const span = document.createElement("span");
              span.className = seg.cls;
              span.textContent = seg.text;
              termLines.append(span);
            } else {
              termLines.append(seg.text);
            }
          });
        } else if (line.cls) {
          const span = document.createElement("span");
          span.className = line.cls;
          span.textContent = line.text;
          termLines.append(span);
        } else {
          termLines.append(line.text);
        }
      });
    }
  }

  termTabs.forEach((tab) => {
    tab.addEventListener("click", () => {
      applyScene(tab.dataset.termTab || "release");
    });
  });

  if (termCopyBtn) {
    termCopyBtn.addEventListener("click", () => {
      const scene = TERMINAL_SCENES[activeSceneKey] || TERMINAL_SCENES.release;
      copyText(scene.copy, termCopyBtn, "Copy");
    });
  }

  // 3. MCP config tabs
  const mcpTabs = Array.from(document.querySelectorAll("[data-mcp-tab]"));
  const mcpPre = document.querySelector("[data-mcp-pre]");
  const mcpCopyBtn = document.querySelector("[data-mcp-copy]");
  let activeMcpKey = "claude";

  function applyMcp(key) {
    const snippet = MCP_SNIPPETS[key] || MCP_SNIPPETS.claude;
    activeMcpKey = key;
    mcpTabs.forEach((tab) => {
      const selected = tab.dataset.mcpTab === key;
      tab.setAttribute("aria-selected", selected ? "true" : "false");
    });
    if (mcpPre) mcpPre.textContent = snippet;
  }

  mcpTabs.forEach((tab) => {
    tab.addEventListener("click", () => {
      applyMcp(tab.dataset.mcpTab || "claude");
    });
  });

  if (mcpCopyBtn) {
    mcpCopyBtn.addEventListener("click", () => {
      copyText(MCP_SNIPPETS[activeMcpKey] || MCP_SNIPPETS.claude, mcpCopyBtn, "Copy");
    });
  }

  applyInstall("npx");
  applyScene("release");
  applyMcp("claude");
})();
