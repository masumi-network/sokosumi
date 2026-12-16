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
    trends: {
      title: "cmo · ~/acme-app",
      brand: "acme.com",
      connected: true,
      prompt: "Adapt this week's top breakout trend for our v2.4 launch and update Thursday's slots",
      copy: 'cmo -p "Adapt this week\'s top breakout trend for our v2.4 launch and update Thursday\'s slots"',
      lines: [
        { cls: "cli-t-cyan", text: "> You" },
        {
          text: "  Adapt this week's top breakout trend for our v2.4 launch and update Thursday's slots",
        },
        { text: "" },
        { cls: "cli-t-green", text: "● Trend Radar · 3 breakouts matched" },
        {
          text: "  Format: \"Side-by-side latency receipt\" (4.6x median reach across dev tools)",
        },
        { text: "" },
        { cls: "cli-t-iris", text: "● Cuso" },
        {
          text: "  Adapted the format to your v2.4 sync engine numbers and swapped 2 Thursday slots:",
        },
        {
          cls: "cli-t-bold",
          text: "   • [LinkedIn]     Cold-start receipt: 1.8s vs 190ms (draft + card queued)",
        },
        {
          cls: "cli-t-bold",
          text: "   • [YouTube/Reel] 45s founder screen-walkthrough script ready",
        },
        { text: "" },
        {
          cls: "cli-t-green",
          text: "  ✓ Strategy & calendar updated · run /plan or /posts to inspect",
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
    curl: 'cmo status\ncmo trends\ncmo call cuso_seo_read',
  };

  function setupTabs(group, render) {
    const tabs = Array.from(document.querySelectorAll(`[data-${group}-tab]`));
    if (!tabs.length) return;
    const copy = document.querySelector(`[data-${group}-copy]`);
    const label = copy?.querySelector("[data-copy-label]");
    let command;
    let version = 0;

    function resetCopy() {
      version++;
      copy?.classList.remove("is-copied");
      if (label) label.textContent = "Copy";
    }

    function select(index) {
      resetCopy();
      tabs.forEach((tab, i) => {
        tab.setAttribute("aria-selected", String(i === index));
        tab.setAttribute("tabindex", i === index ? "0" : "-1");
      });
      command = render(tabs[index].dataset[`${group}Tab`]);
    }

    tabs.forEach((tab, i) => {
      tab.setAttribute("aria-controls", `cli-${group}-panel`);
      tab.addEventListener("click", () => select(i));
      tab.addEventListener("keydown", (event) => {
        let next;
        if (event.key === "ArrowRight") next = (i + 1) % tabs.length;
        else if (event.key === "ArrowLeft") next = (i + tabs.length - 1) % tabs.length;
        else if (event.key === "Home") next = 0;
        else if (event.key === "End") next = tabs.length - 1;
        else return;
        event.preventDefault();
        select(next);
        tabs[next].focus();
      });
    });

    copy?.addEventListener("click", async () => {
      resetCopy();
      const attempt = version;
      try {
        await navigator.clipboard.writeText(command);
        if (attempt !== version) return;
        copy.classList.add("is-copied");
        label.textContent = "Copied";
      } catch {
        if (attempt !== version) return;
        label.textContent = "Blocked";
      }
      window.setTimeout(() => {
        if (attempt === version) resetCopy();
      }, 1600);
    });

    select(0);
  }

  const installCode = document.querySelector("[data-install-code]");
  const installMeta = document.querySelector("[data-install-meta]");
  setupTabs("install", (key) => {
    const spec = INSTALL_METHODS[key];
    if (installCode) installCode.textContent = spec.command;
    if (installMeta) installMeta.textContent = spec.meta;
    return spec.command;
  });

  const termTitle = document.querySelector("[data-term-title]");
  const termBrand = document.querySelector("[data-term-brand]");
  const termConn = document.querySelector("[data-term-conn]");
  const termLines = document.querySelector("[data-term-lines]");
  const termPrompt = document.querySelector("[data-term-prompt]");
  setupTabs("term", (key) => {
    const scene = TERMINAL_SCENES[key];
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
    return scene.copy;
  });

  const mcpPre = document.querySelector("[data-mcp-pre]");
  setupTabs("mcp", (key) => {
    const snippet = MCP_SNIPPETS[key];
    if (mcpPre) mcpPre.textContent = snippet;
    return snippet;
  });
})();
