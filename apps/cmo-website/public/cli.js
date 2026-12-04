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
    chat: {
      title: "cmo — Interactive TUI (provenmetal.com)",
      prompt: "Draft 3 LinkedIn launch posts from @CHANGELOG.md",
      copy: 'cmo -p "Draft 3 LinkedIn launch posts from @CHANGELOG.md"',
      lines: [
        { cls: "cli-t-cyan", text: "> You" },
        { text: "  Draft 3 LinkedIn launch posts from @CHANGELOG.md" },
        { cls: "cli-t-muted", text: "  Attached local file: CHANGELOG.md (2.4 KB)" },
        { text: "" },
        { cls: "cli-t-iris", text: "● Cuso" },
        {
          text: "  Read CHANGELOG.md and matched your Brand Brain voice.",
        },
        {
          text: "  Queued 3 LinkedIn drafts for Tuesday, Thursday, and Friday:",
        },
        {
          cls: "cli-t-bold",
          text: "   1. Why we cut quote turnaround from 4 days to 60 seconds",
        },
        {
          cls: "cli-t-bold",
          text: "   2. Behind the new alloy cert verifier (3-slide carousel)",
        },
        {
          cls: "cli-t-bold",
          text: "   3. Customer teardown: how one shop saved 14 hrs/week",
        },
        { text: "" },
        {
          cls: "cli-t-green",
          text: "  ✓ Waiting for your approval · Run /posts to review or approve",
        },
      ],
    },
    seo: {
      title: "cmo — Weekly SEO, GEO & Trend Radar",
      prompt: "/seo",
      copy: "cmo seo",
      lines: [
        { cls: "cli-t-cyan", text: "> You" },
        { text: "  /seo" },
        { text: "" },
        { cls: "cli-t-iris", text: "● SEO, GEO & AEO Audit · Last 28 days" },
        {
          cls: "cli-t-bold",
          text: "  Search Console: 14,820 impressions (+31%) · 612 clicks (+24%)",
        },
        { text: "" },
        { cls: "cli-t-muted", text: "  Top opportunities:" },
        {
          text: "  • /pricing missing FAQPage schema for AI answer citations (GEO)",
        },
        {
          text: "  • Ranking #6 for 'automated marketing for founders' — draft ready",
        },
        {
          text: "  • Competitor ad spike detected on Meta (3 new short-video hooks)",
        },
        { text: "" },
        {
          cls: "cli-t-green",
          text: "  ✓ Run /trends or /competitors for full breakdown",
        },
      ],
    },
    json: {
      title: "cmo — One-shot & pipeable JSON automation",
      prompt: "cmo status calendar --json | jq '.upcoming[0]'",
      copy: "cmo status calendar --json",
      lines: [
        { cls: "cli-t-muted", text: "$ cmo status calendar --json" },
        { text: "{" },
        { text: '  "project": "provenmetal.com",' },
        { text: '  "connectedChannels": ["linkedin", "x", "instagram", "youtube"],' },
        { text: '  "awaitingApproval": 2,' },
        { text: '  "upcoming": [' },
        {
          cls: "cli-t-bold",
          text: '    { "channel": "linkedin", "scheduledFor": "Thu 09:30", "status": "needs_approval" },',
        },
        {
          text: '    { "channel": "x", "scheduledFor": "Thu 14:00", "status": "scheduled" }',
        },
        { text: "  ]" },
        { text: "}" },
      ],
    },
    council: {
      title: "cmo — 12-advisor Marketing Council via MCP",
      prompt: 'cmo -p "Convene the Marketing Council on our Q2 pricing page"',
      copy: 'cmo -p "Convene the Marketing Council on our Q2 pricing page"',
      lines: [
        { cls: "cli-t-cyan", text: "> You" },
        { text: "  Convene the Marketing Council on our Q2 pricing page" },
        { text: "" },
        {
          cls: "cli-t-iris",
          text: "● Marketing Council (April Dunford · Alex Hormozi · Rory Sutherland)",
        },
        {
          text: "  April Dunford: Lead with the replacement anchor — 'head of marketing,",
        },
        {
          text: "  price of a tool' beats listing AI credit counts above the fold.",
        },
        {
          text: "  Alex Hormozi: Put the 14-day full refund right under the checkout CTA.",
        },
        {
          text: "  Rory Sutherland: Pre-select Yearly so the monthly equivalent feels small.",
        },
        { text: "" },
        {
          cls: "cli-t-green",
          text: "  ✓ 29 MCP tools + 9 built-in playbooks live at https://mcp.cmo.xyz",
        },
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
    curl: 'cmo login\ncmo tools\ncmo call cuso_get_status --input \'{"section":"overview"}\'',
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

  // 2. Interactive terminal showcase
  const termTabs = Array.from(document.querySelectorAll("[data-term-tab]"));
  const termTitle = document.querySelector("[data-term-title]");
  const termLines = document.querySelector("[data-term-lines]");
  const termPrompt = document.querySelector("[data-term-prompt]");
  const termCopyBtn = document.querySelector("[data-term-copy]");
  let activeSceneKey = "chat";

  function applyScene(key) {
    const scene = TERMINAL_SCENES[key] || TERMINAL_SCENES.chat;
    activeSceneKey = key;
    termTabs.forEach((tab) => {
      const selected = tab.dataset.termTab === key;
      tab.setAttribute("aria-selected", selected ? "true" : "false");
    });
    if (termTitle) termTitle.textContent = scene.title;
    if (termPrompt) termPrompt.textContent = scene.prompt;
    if (termLines) {
      termLines.textContent = "";
      scene.lines.forEach((line, idx) => {
        if (idx > 0) termLines.append("\n");
        if (line.cls) {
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
      applyScene(tab.dataset.termTab || "chat");
    });
  });

  if (termCopyBtn) {
    termCopyBtn.addEventListener("click", () => {
      const scene = TERMINAL_SCENES[activeSceneKey] || TERMINAL_SCENES.chat;
      copyText(scene.copy, termCopyBtn, "Copy");
    });
  }

  // 3. Click-to-copy command rows
  const cmdRows = Array.from(document.querySelectorAll("[data-copy-cmd]"));
  cmdRows.forEach((row) => {
    row.addEventListener("click", () => {
      const cmd = row.dataset.copyCmd || "";
      if (!cmd) return;
      copyText(cmd, row, "Copy");
    });
  });

  // 4. MCP config tabs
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
  applyScene("chat");
  applyMcp("claude");
})();
