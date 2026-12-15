(() => {
  const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;

  function isDark() {
    return document.documentElement.dataset.theme === "dark";
  }

  function poseSrc(pose) {
    return `/assets/cuso/${pose}-gs${isDark() ? "-dark" : ""}.svg`;
  }

  function initHeroCuso() {
    const painter = document.getElementById("painter");
    if (!painter) return;
    const figure = painter.querySelector(".cuso-figure");
    const wave = figure.querySelector(".cuso-wave");
    const juggle = figure.querySelector(".cuso-juggle");
    const flip = figure.querySelector(".cuso-flip");
    const canvas = figure.querySelector("canvas");
    // WebKit skips the dark theme filter on a GPU-backed video canvas.
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    const motion = matchMedia("(prefers-reduced-motion: no-preference)");
    const tricks = [juggle, flip, wave];
    let visible = false;
    let active;
    let queued;
    let next = 0;
    let timer;
    let greeting;
    let bounce;
    let frame;

    // Keep the resting pose visible until the decoder supplies a frame.
    function draw(video) {
      if (active !== video) return;
      if (video.readyState >= video.HAVE_CURRENT_DATA) {
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      }
      frame = video.requestVideoFrameCallback
        ? video.requestVideoFrameCallback(() => draw(video))
        : requestAnimationFrame(() => draw(video));
    }

    function greet() {
      clearTimeout(greeting);
      painter.classList.add("greeting");
      greeting = setTimeout(() => painter.classList.remove("greeting"), 2400);
    }

    function hop() {
      if (bounce?.playState === "running") return;
      bounce = figure.animate(
        [
          { transform: "none" },
          { transform: "scale(1.03, .95)", offset: 0.2 },
          { transform: "translateY(-4%)", offset: 0.55 },
          { transform: "none" },
        ],
        { duration: 340, easing: "ease-in-out" },
      );
    }

    function stop() {
      clearTimeout(timer);
      if (!active) return;
      active.pause();
      if (active.cancelVideoFrameCallback) active.cancelVideoFrameCallback(frame);
      else cancelAnimationFrame(frame);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      frame = null;
      painter.classList.remove("performing");
      active = null;
    }

    function finish(video) {
      if (active !== video) return;
      stop();
      if (queued) {
        const pending = queued;
        queued = null;
        perform(pending);
      } else {
        timer = setTimeout(advance, video === wave ? 4100 : 8500);
      }
    }

    function perform(video) {
      if (!ctx || !visible || document.hidden || !motion.matches) return;
      // A tap can interrupt the wave. Let Cuso land before starting another trick.
      if (active === wave || frame == null) stop();
      if (active) {
        queued = video;
        return;
      }
      clearTimeout(timer);
      active = video;
      if (video.currentTime) video.currentTime = 0;
      if (video === wave) {
        greet();
        hop();
      }
      timer = setTimeout(() => finish(video), 2300);
      video.play().catch((error) => {
        if (active !== video || error.name === "AbortError") return;
        greet();
        finish(video);
      });
    }

    function advance() {
      perform(tricks[next]);
      next = (next + 1) % tricks.length;
    }

    function sync() {
      stop();
      queued = null;
      bounce?.cancel();
      if (!ctx || !visible || document.hidden || !motion.matches) return;
      for (const video of tricks) {
        if (!video.src) video.src = video.dataset.src;
      }
      timer = setTimeout(() => perform(wave), 650);
    }

    // Pay the first canvas upload cost before the welcome animation starts.
    wave.addEventListener("loadeddata", () => {
      if (!active && motion.matches) ctx.drawImage(wave, 0, 0);
    }, { once: true });
    for (const video of tricks) {
      video.addEventListener("playing", () => {
        if (video !== active) return;
        clearTimeout(timer);
        timer = setTimeout(() => finish(video), (video.duration + 1) * 1000);
        painter.classList.toggle("performing", video !== wave);
        if (frame == null) draw(video);
      });
      video.addEventListener("ended", () => finish(video));
      video.addEventListener("error", () => finish(video));
    }
    if ("IntersectionObserver" in window) {
      new IntersectionObserver(([entry]) => {
        visible = entry.isIntersecting;
        sync();
      }).observe(painter);
    } else {
      visible = true;
      sync();
    }
    document.addEventListener("visibilitychange", sync);
    motion.addEventListener("change", sync);
    painter.addEventListener("click", () => {
      if (!motion.matches) return greet();
      hop();
      if (!queued) advance();
    });
    document.addEventListener("waitlist:joined", () => {
      const count = document.getElementById("wlCount");
      const n = Number.parseInt(count?.textContent || "", 10);
      if (Number.isFinite(n)) count.textContent = String(n + 1);
      perform(flip);
    });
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

  // ---- Page-wide Transparent Cuso Videos (play when visible, pause off-screen) ----
  function initPageCusoVideos() {
    const stages = Array.from(document.querySelectorAll("[data-cuso-video]"));
    if (!stages.length) return;

    if (reducedMotion) {
      for (const stage of stages) stage.classList.add("is-static");
      return;
    }

    const playStage = (stage) => {
      if (stage.classList.contains("is-static")) return;
      const vid = stage.querySelector("video");
      if (!vid) return;
      vid.play().catch((err) => {
        if (err && err.name === "AbortError") return;
        stage.classList.add("is-static");
      });
    };

    const pauseStage = (stage) => {
      const vid = stage.querySelector("video");
      if (vid && !vid.paused) vid.pause();
    };

    for (const stage of stages) {
      const vid = stage.querySelector("video");
      if (!vid) {
        stage.classList.add("is-static");
        continue;
      }
      vid.addEventListener("error", () => stage.classList.add("is-static"));
    }

    if (typeof IntersectionObserver === "function") {
      const io = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            if (entry.isIntersecting && !document.hidden) playStage(entry.target);
            else pauseStage(entry.target);
          }
        },
        { rootMargin: "120px 0px", threshold: 0.05 },
      );
      for (const stage of stages) io.observe(stage);
      document.addEventListener("visibilitychange", () => {
        if (document.hidden) {
          for (const stage of stages) pauseStage(stage);
        } else {
          for (const stage of stages) {
            const rect = stage.getBoundingClientRect();
            if (rect.bottom > -120 && rect.top < window.innerHeight + 120) {
              playStage(stage);
            }
          }
        }
      });
    } else {
      for (const stage of stages) playStage(stage);
    }
  }

  // ---- Interactive Agent Stage (Cuso collaborating with Claude Code, Hermes, Grok Bot, OpenClaw, Meta Muse, Codex) ----
  function initAgentStage() {
    const stage = document.querySelector("[data-agent-stage]");
    if (!stage) return;
    const tiles = Array.from(stage.querySelectorAll("[data-agent]"));
    const cusoStage = document.getElementById("agentCusoStage");
    const img = document.getElementById("agentCusoImg");
    const who = document.getElementById("agentFromWho");
    const ask = document.getElementById("agentFromText");
    const reply = document.getElementById("agentCusoReply");
    if (!img || !who || !ask || !reply || !tiles.length) return;

    const videosByPose = new Map();
    if (cusoStage) {
      for (const vid of cusoStage.querySelectorAll("video[data-pose]")) {
        const pose = vid.dataset.pose;
        if (pose) videosByPose.set(pose, vid);
        vid.addEventListener("error", () => cusoStage.classList.add("is-static"));
      }
      if (reducedMotion || videosByPose.size === 0) {
        cusoStage.classList.add("is-static");
      }
    }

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
        ask: '"Prep Friday\'s short demo for TikTok and YouTube Shorts."',
        reply: '"Script and clip are ready for Fri 17:00. Waiting for your tap."',
      },
      metamuse: {
        name: "Meta Muse",
        pose: "idea",
        ask: '"Turn our winning Meta ads into this week\'s Reels and posts."',
        reply: '"Built 3 Reel scripts and 4 social drafts queued for your OK."',
      },
      codex: {
        name: "Codex",
        pose: "correct",
        ask: '"Check our Google Search Ads and trim weak keywords."',
        reply: '"Paused 6 low-intent terms and queued a fresh ad group for review."',
      },
    };

    const order = tiles.map((t) => t.dataset.agent);
    let idx = 0;
    let currentKey = order[0];
    let stageVisible = true;
    let timer = null;

    function syncVideoPose(pose) {
      if (!cusoStage || cusoStage.classList.contains("is-static")) return;
      for (const [p, vid] of videosByPose.entries()) {
        if (p === pose) {
          vid.classList.add("is-active");
          if (stageVisible && !document.hidden) {
            vid.play().catch(() => cusoStage.classList.add("is-static"));
          }
        } else {
          vid.classList.remove("is-active");
          if (!vid.paused) vid.pause();
        }
      }
    }

    function select(key) {
      const s = SCENES[key];
      if (!s) return;
      currentKey = key;
      idx = order.indexOf(key);
      tiles.forEach((t) => t.classList.toggle("is-active", t.dataset.agent === key));
      img.dataset.pose = s.pose;
      img.src = poseSrc(s.pose);
      syncVideoPose(s.pose);
      who.textContent = s.name;
      ask.textContent = s.ask;
      reply.textContent = s.reply;
    }

    if (cusoStage && !reducedMotion && typeof IntersectionObserver === "function") {
      const io = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            stageVisible = entry.isIntersecting;
            const activePose = SCENES[currentKey]?.pose || "idea";
            if (stageVisible && !document.hidden) {
              syncVideoPose(activePose);
            } else {
              for (const vid of videosByPose.values()) {
                if (!vid.paused) vid.pause();
              }
            }
          }
        },
        { rootMargin: "120px 0px", threshold: 0.05 },
      );
      io.observe(cusoStage);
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
      }, 4200);
    }
  }

  // ---- Special Friend Invite Card (?ref=<code>) ----
  function initRefInvite() {
    const card = document.getElementById("refInviteCard");
    if (!card) return;
    const REF_CODE_RE = /^[a-z0-9_-]{4,64}$/i;
    const REF_STORAGE_KEY = "cmo_waitlist_ref_v1";
    let ref = "";
    try {
      const urlRef = new URLSearchParams(window.location.search).get("ref")?.trim() || "";
      if (urlRef && REF_CODE_RE.test(urlRef)) {
        ref = urlRef;
      } else {
        const saved = window.sessionStorage?.getItem(REF_STORAGE_KEY) || "";
        if (saved && REF_CODE_RE.test(saved)) ref = saved;
      }
    } catch {}
    if (!ref) return;

    const imgEl = document.getElementById("refInviteImg");
    const rarityEl = document.getElementById("refInviteRarity");
    const titleEl = document.getElementById("refInviteTitle");
    const codeLabelEl = document.getElementById("refInviteCodeLabel");
    const submitBtn = document.getElementById("heroSubmitBtn");

    card.hidden = false;
    if (codeLabelEl) codeLabelEl.textContent = `Invite #${ref.slice(0, 8).toUpperCase()}`;
    if (submitBtn) {
      submitBtn.dataset.defaultLabel = "Claim +25 spots";
      submitBtn.textContent = "Claim +25 spots";
    }

    function applyReferrerCard(cusoCard) {
      if (!cusoCard || !cusoCard.name) return;
      if (imgEl && cusoCard.art) {
        imgEl.src = cusoCard.art;
        imgEl.alt = cusoCard.name;
      }
      if (rarityEl && cusoCard.rarity) {
        rarityEl.textContent = cusoCard.rarity;
        rarityEl.dataset.rarity = String(cusoCard.rarity).toLowerCase();
        rarityEl.hidden = false;
      }
      if (titleEl) {
        titleEl.textContent = `Your friend got ${cusoCard.name} and invited you.`;
      }
    }

    if (ref.toLowerCase() === "demo") {
      applyReferrerCard({
        name: "Golden-Crown Cuso",
        rarity: "MYTHIC",
        art: "/assets/cuso/cards/golden-cmo.jpg",
      });
      return;
    }

    fetch(`/api/waitlist?code=${encodeURIComponent(ref)}`, {
      headers: { Accept: "application/json" },
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data?.cusoCard) applyReferrerCard(data.cusoCard);
      })
      .catch(() => {});
  }

  // ---- Platform Pills Hover / Tap Descriptions ----
  function initPlatformPills() {
    const grid = document.getElementById("platformGrid");
    const detail = document.getElementById("platformDetail");
    if (!grid || !detail) return;
    const pills = Array.from(grid.querySelectorAll(".logo-pill[data-platform]"));
    if (!pills.length) return;

    let pinned = null;

    function show(pill) {
      pills.forEach((p) => p.classList.toggle("is-active", p === pill));
      if (!pill) {
        detail.classList.remove("is-active");
        return;
      }
      const name = pill.dataset.platform || "";
      const desc = pill.dataset.desc || "";
      detail.textContent = "";
      const strong = document.createElement("span");
      strong.className = "platform-detail__name";
      strong.textContent = name;
      const sep = document.createElement("span");
      sep.className = "platform-detail__sep";
      sep.setAttribute("aria-hidden", "true");
      sep.textContent = "·";
      const copy = document.createElement("span");
      copy.textContent = desc;
      detail.append(strong, sep, copy);
      detail.classList.add("is-active");
    }

    for (const pill of pills) {
      pill.addEventListener("mouseenter", () => show(pill));
      pill.addEventListener("focus", () => show(pill));
      pill.addEventListener("click", () => {
        pinned = pinned === pill ? null : pill;
        show(pinned);
      });
    }

    grid.addEventListener("mouseleave", () => {
      show(pinned);
    });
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
  initPageCusoVideos();
  initRefInvite();
  initPlatformPills();
  initAgentStage();
  initCopyButtons();
  initLiveWaitlistCount();
})();
