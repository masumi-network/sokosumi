(() => {
  const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;

  function isDark() {
    return document.documentElement.dataset.theme === "dark";
  }

  function poseSrc(pose) {
    return `/assets/cuso/${pose}-gs${isDark() ? "-dark" : ""}.svg`;
  }

  // ---- Hero Cuso Iris Highlight Sweep ----
  function initHeroCuso() {
    const hl = document.getElementById("hl");
    const bg = document.getElementById("hlBg");
    const painter = document.getElementById("painter");
    const img = document.getElementById("painterImg");
    if (!hl || !bg || !painter || !img) return;

    let currentPose = "friendly";

    function setPose(pose) {
      currentPose = pose;
      img.src = poseSrc(pose);
    }

    function placeAtEnd() {
      const finalX = hl.offsetWidth + 14;
      painter.style.transition = "none";
      painter.style.transform = `translateX(${finalX}px)`;
    }

    if (reducedMotion) {
      bg.classList.add("painted");
      setPose("friendly");
      placeAtEnd();
    } else {
      setTimeout(() => {
        const finalX = hl.offsetWidth + 14;
        bg.style.transition = "none";
        bg.classList.remove("painted");
        painter.classList.remove("waving");
        setPose("walking");
        painter.style.transition = "none";
        painter.style.transform = "translateX(-18px)";
        void bg.offsetWidth;
        bg.style.transition = "transform 1.05s cubic-bezier(.22,1,.36,1)";
        painter.style.transition = "transform 1.05s cubic-bezier(.22,1,.36,1)";
        painter.classList.add("walking");
        bg.classList.add("painted");
        painter.style.transform = `translateX(${finalX}px)`;
        setTimeout(() => {
          painter.classList.remove("walking");
          setPose("friendly");
          painter.classList.add("waving");
        }, 1070);
      }, 140);
    }

    window.addEventListener("resize", placeAtEnd);

    const heroEmail = document.getElementById("hero-email");
    const heroUrl = document.getElementById("hero-url");
    heroEmail?.addEventListener("focus", () => setPose("idea"));
    heroUrl?.addEventListener("focus", () => setPose("researching"));
    document.addEventListener("waitlist:joined", () => {
      setPose("correct");
      const countEl = document.getElementById("wlCount");
      if (countEl) {
        const n = Number.parseInt(countEl.textContent || "", 10);
        if (Number.isFinite(n)) countEl.textContent = String(n + 1);
      }
    });

    // Keep pose asset synced when theme toggles
    document.addEventListener("cmo:theme-change", () => setPose(currentPose));
  }

  // ---- Copy MCP Endpoint ----
  function initCopyButtons() {
    for (const btn of document.querySelectorAll("[data-copy]")) {
      btn.addEventListener("click", async () => {
        const value = btn.getAttribute("data-copy") || "";
        try {
          await navigator.clipboard.writeText(value);
        } catch {}
        const prev = btn.textContent;
        btn.textContent = "Copied";
        setTimeout(() => {
          btn.textContent = prev;
        }, 1500);
      });
    }
  }

  // ---- Theme Toggle (System -> Light -> Dark) ----
  function initThemeToggle() {
    const root = document.documentElement;
    const button = document.querySelector("[data-theme-toggle]");
    const system = matchMedia("(prefers-color-scheme: dark)");
    const NEXT = { system: "light", light: "dark", dark: "system" };
    const LABEL = { system: "System", light: "Light", dark: "Dark" };
    let choice = "system";
    try {
      choice = localStorage.getItem("theme") || "system";
    } catch {}
    if (!LABEL[choice]) choice = "system";

    const apply = () => {
      const theme = choice === "system" ? (system.matches ? "dark" : "light") : choice;
      root.dataset.theme = theme;
      if (button) button.textContent = `Theme: ${LABEL[choice]}`;
      const meta = document.querySelector('meta[name="theme-color"]');
      if (meta) meta.content = theme === "dark" ? "#08080a" : "#ffffff";
      document.dispatchEvent(new CustomEvent("cmo:theme-change", { detail: { theme } }));
    };

    button?.addEventListener("click", () => {
      choice = NEXT[choice];
      try {
        if (choice === "system") localStorage.removeItem("theme");
        else localStorage.setItem("theme", choice);
      } catch {}
      apply();
    });

    system.addEventListener("change", apply);
    apply();
  }

  // ---- Interactive Agent Stage (Cuso collaborating with Claude Code, Hermes, Grok Bot, OpenClaw, Cursor, Codex) ----
  function initAgentStage() {
    const stage = document.querySelector("[data-agent-stage]");
    if (!stage) return;
    const tiles = Array.from(stage.querySelectorAll("[data-agent]"));
    const img = document.getElementById("agentCusoImg");
    const who = document.getElementById("agentFromWho");
    const ask = document.getElementById("agentFromText");
    const reply = document.getElementById("agentCusoReply");
    if (!img || !who || !ask || !reply || !tiles.length) return;

    const SCENES = {
      claude: {
        name: "Claude Code",
        pose: "idea",
        ask: '"Draft next week\'s LinkedIn launch posts for v2.4."',
        reply: '"Done. 4 on-brand drafts are queued in your calendar for your OK."',
      },
      hermes: {
        name: "Hermes",
        pose: "researching",
        ask: '"Audit our landing pages for quick SEO ranking wins."',
        reply: '"Found 3 high-intent gaps. Drafting page fixes and an article now."',
      },
      grok: {
        name: "Grok Bot",
        pose: "watching",
        ask: '"What are our top competitors pushing this week?"',
        reply: '"Spotted 2 breakout threads and a fresh Meta Ad angle. Adapting."',
      },
      openclaw: {
        name: "OpenClaw",
        pose: "correct",
        ask: '"Prep Friday\'s short-form demo for TikTok and YouTube Shorts."',
        reply: '"Script and clip are ready for Fri 17:00. Waiting for your tap."',
      },
      cursor: {
        name: "Cursor",
        pose: "idea",
        ask: '"We just merged the new API release. Turn the changelog into posts."',
        reply: '"Built a 4-post X thread and a visual carousel from the release notes."',
      },
      codex: {
        name: "Codex",
        pose: "correct",
        ask: '"Check our Google Search Ads and trim weak keywords."',
        reply: '"Paused 6 low-intent terms and proposed a fresh ad group for review."',
      },
    };

    const order = tiles.map((t) => t.dataset.agent);
    let idx = 0;
    let currentKey = order[0];
    let timer = null;

    function select(key) {
      const s = SCENES[key];
      if (!s) return;
      currentKey = key;
      idx = order.indexOf(key);
      tiles.forEach((t) => t.classList.toggle("is-active", t.dataset.agent === key));
      img.src = poseSrc(s.pose);
      who.textContent = s.name;
      ask.textContent = s.ask;
      reply.textContent = s.reply;
    }

    tiles.forEach((tile) => {
      tile.addEventListener("click", () => {
        select(tile.dataset.agent);
        if (timer) {
          clearInterval(timer);
          timer = null;
        }
      });
    });

    document.addEventListener("cmo:theme-change", () => select(currentKey));
    select(currentKey);

    if (!reducedMotion) {
      timer = setInterval(() => {
        idx = (idx + 1) % order.length;
        select(order[idx]);
      }, 3400);
    }
  }

  function initLiveWaitlistCount() {
    const countEl = document.getElementById("wlCount");
    if (!countEl) return;
    fetch("/api/waitlist?stats=1", { headers: { Accept: "application/json" } })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data && typeof data.totalWaitlist === "number" && data.totalWaitlist > 0) {
          countEl.textContent = String(data.totalWaitlist);
        }
      })
      .catch(() => {});
  }

  initThemeToggle();
  initHeroCuso();
  initAgentStage();
  initCopyButtons();
  initLiveWaitlistCount();
})();
