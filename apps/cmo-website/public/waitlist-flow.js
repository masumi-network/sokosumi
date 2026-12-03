(() => {
  const SESSION_KEY = "cmo_waitlist_state_v1";
  const DEMO_CARD = {
    id: "idea",
    name: "Lightbulb Cuso",
    rarity: "RARE",
    rarityPct: 9,
    boost: 20,
    bg: "#FFD300",
    trait: "Ships a 30-day strategy before coffee.",
  };

  const els = {
    rankChip: document.getElementById("rankChip"),
    rankNum: document.getElementById("rankNum"),
    rankDelta: document.getElementById("rankDelta"),
    stageLoading: document.getElementById("stageLoading"),
    loadingTitle: document.getElementById("loadingTitle"),
    loadingText: document.getElementById("loadingText"),
    loadingCta: document.getElementById("loadingCta"),
    stage1: document.getElementById("stage1"),
    s1Pos: document.getElementById("s1Pos"),
    capsuleBtn: document.getElementById("capsuleBtn"),
    openCapsuleBtn: document.getElementById("openCapsuleBtn"),
    stage1Err: document.getElementById("stage1Err"),
    stage2: document.getElementById("stage2"),
    s2Meta: document.getElementById("s2Meta"),
    s2Title: document.getElementById("s2Title"),
    s2Lead: document.getElementById("s2Lead"),
    shareCard: document.getElementById("shareCard"),
    cardRarity: document.getElementById("cardRarity"),
    cardPos: document.getElementById("cardPos"),
    cardName: document.getElementById("cardName"),
    cardTrait: document.getElementById("cardTrait"),
    cardImg: document.getElementById("cardImg"),
    cardFoot: document.getElementById("cardFoot"),
    shareXBtn: document.getElementById("shareXBtn"),
    downloadCardBtn: document.getElementById("downloadCardBtn"),
    skipXBtn: document.getElementById("skipXBtn"),
    stage2Err: document.getElementById("stage2Err"),
    stage3: document.getElementById("stage3"),
    s3Meta: document.getElementById("s3Meta"),
    s3Pos: document.getElementById("s3Pos"),
    refUrl: document.getElementById("refUrl"),
    copyRefBtn: document.getElementById("copyRefBtn"),
    s3CardName: document.getElementById("s3CardName"),
    s3RefCount: document.getElementById("s3RefCount"),
    viewCardAgainBtn: document.getElementById("viewCardAgainBtn"),
  };

  const params = new URLSearchParams(window.location.search);
  const isDemo = params.get("demo") === "1";
  const demoStep = Number(params.get("step") || "1");

  let state = null;
  let busy = false;

  function showPanel(panel) {
    for (const key of ["stageLoading", "stage1", "stage2", "stage3"]) {
      els[key]?.classList.toggle("is-active", els[key] === panel);
    }
  }

  function persistState(next) {
    try {
      window.sessionStorage.setItem(SESSION_KEY, JSON.stringify(next));
    } catch {}
  }

  function readCachedState(code) {
    try {
      const raw = window.sessionStorage.getItem(SESSION_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!code || parsed?.referralCode?.toLowerCase() === code.toLowerCase()) {
        return parsed;
      }
    } catch {}
    return null;
  }

  function formatPos(pos) {
    return `#${typeof pos === "number" && pos > 0 ? pos : 1}`;
  }

  function inviteLinkFor(code) {
    const origin =
      window.location.origin && window.location.origin.startsWith("http")
        ? window.location.origin
        : "https://www.cmo.xyz";
    return `${origin}/?ref=${encodeURIComponent(code || "")}`;
  }

  function updateRankChip(bump) {
    if (!state || !els.rankChip) return;
    els.rankChip.hidden = false;
    els.rankNum.textContent = formatPos(state.position);
    if (state.totalBoost > 0) {
      els.rankDelta.textContent = `+${state.totalBoost}`;
      els.rankDelta.classList.add("show");
    } else {
      els.rankDelta.classList.remove("show");
    }
    if (bump) {
      els.rankChip.classList.add("is-bumped");
      setTimeout(() => els.rankChip.classList.remove("is-bumped"), 680);
    }
  }

  function renderCard() {
    if (!state?.cusoCard) return;
    const card = state.cusoCard;
    els.shareCard.style.background = card.bg || "#FFD300";
    els.cardRarity.textContent = `${card.rarity} · ${card.rarityPct}%`;
    els.cardPos.textContent = `WAITLIST ${formatPos(state.position)}`;
    els.cardName.textContent = card.name;
    els.cardTrait.textContent = card.trait;
    els.cardImg.src = `/assets/cuso/${card.id}-sticker.svg`;
    els.cardImg.alt = card.name;
    els.cardFoot.textContent = `I pulled ${card.name} on CMO.XYZ`;
  }

  function renderStage(forcedStep, { animateCard = false, bumpRank = false } = {}) {
    if (!state) return;
    updateRankChip(bumpRank);

    const step =
      forcedStep ||
      (!state.cusoCard ? 1 : !state.sharedOnX ? 2 : 3);

    if (step === 1) {
      els.s1Pos.textContent = formatPos(state.position);
      showPanel(els.stage1);
      return;
    }

    if (step === 2) {
      const card = state.cusoCard || DEMO_CARD;
      renderCard();
      els.s2Meta.textContent = `Step 2 of 3 · +${card.boost} spots unlocked`;
      els.s2Title.textContent = `You got ${card.name}.`;
      els.s2Lead.innerHTML = state.sharedOnX
        ? `You already unlocked your <strong>+50 spots</strong> X boost. Download your card or share it anytime.`
        : `Share your card on X to jump another <strong>50 spots</strong>.`;
      els.shareXBtn.textContent = state.sharedOnX
        ? "Post again on X"
        : "Share on X (+50 spots)";
      els.skipXBtn.textContent = state.sharedOnX
        ? "Back to my invite link"
        : "Skip for now";
      if (animateCard) {
        els.shareCard.classList.remove("is-pop");
        void els.shareCard.offsetWidth;
        els.shareCard.classList.add("is-pop");
      }
      showPanel(els.stage2);
      return;
    }

    // Step 3
    els.s3Pos.textContent = formatPos(state.position);
    els.s3Meta.textContent =
      state.totalBoost > 0
        ? `Step 3 of 3 · +${state.totalBoost} spots climbed`
        : "Step 3 of 3 · Invite founders";
    els.refUrl.textContent = inviteLinkFor(state.referralCode);
    els.s3CardName.textContent = state.cusoCard ? state.cusoCard.name : "Locked";
    const count = state.referralCount || 0;
    els.s3RefCount.textContent =
      count === 1 ? "1 friend joined" : `${count} friends joined`;
    showPanel(els.stage3);
  }

  function showMissing(title, text) {
    els.loadingTitle.textContent = title;
    els.loadingText.textContent = text;
    els.loadingCta.hidden = false;
    showPanel(els.stageLoading);
  }

  async function handleDraw() {
    if (busy || !state) return;
    if (state.cusoCard) {
      renderStage(2);
      return;
    }
    busy = true;
    els.openCapsuleBtn.disabled = true;
    els.capsuleBtn.disabled = true;
    els.stage1Err.hidden = true;
    els.capsuleBtn.classList.remove("is-shaking");
    void els.capsuleBtn.offsetWidth;
    els.capsuleBtn.classList.add("is-shaking");

    const minDelay = new Promise((resolve) => setTimeout(resolve, 620));

    try {
      let next;
      if (isDemo) {
        await minDelay;
        next = {
          ...state,
          position: Math.max(1, (state.position || 413) - DEMO_CARD.boost),
          cusoCard: DEMO_CARD,
          cardBoost: DEMO_CARD.boost,
          totalBoost: (state.totalBoost || 0) + DEMO_CARD.boost,
        };
      } else {
        const [res] = await Promise.all([
          fetch("/api/waitlist-action", {
            method: "POST",
            headers: { "Content-Type": "application/json", Accept: "application/json" },
            body: JSON.stringify({ action: "draw", code: state.referralCode }),
          }),
          minDelay,
        ]);
        const body = await res.json().catch(() => null);
        if (!res.ok || !body?.ok) {
          throw new Error(body?.error || "Could not open your capsule. Please try again.");
        }
        next = body;
      }
      state = next;
      persistState(state);
      renderStage(2, { animateCard: true, bumpRank: true });
    } catch (err) {
      els.stage1Err.textContent = err?.message || "Could not open your capsule. Please try again.";
      els.stage1Err.hidden = false;
    } finally {
      busy = false;
      els.openCapsuleBtn.disabled = false;
      els.capsuleBtn.disabled = false;
    }
  }

  async function handleShareX() {
    if (busy || !state) return;
    const card = state.cusoCard || DEMO_CARD;
    const link = inviteLinkFor(state.referralCode);
    const tweetText = `I just pulled ${card.name} (${card.rarity}) on the @cmoxyz waitlist! Join with my link so we both get our AI CMO faster:`;
    const intentUrl = `https://x.com/intent/tweet?text=${encodeURIComponent(tweetText)}&url=${encodeURIComponent(link)}`;
    window.open(intentUrl, "_blank", "noopener,noreferrer");

    if (state.sharedOnX) {
      renderStage(3);
      return;
    }

    busy = true;
    els.shareXBtn.disabled = true;
    els.stage2Err.hidden = true;
    try {
      let next;
      if (isDemo) {
        next = {
          ...state,
          position: Math.max(1, (state.position || 393) - 50),
          sharedOnX: true,
          xBoost: 50,
          totalBoost: (state.totalBoost || 0) + 50,
        };
      } else {
        const res = await fetch("/api/waitlist-action", {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({ action: "share_x", code: state.referralCode }),
        });
        const body = await res.json().catch(() => null);
        if (!res.ok || !body?.ok) {
          throw new Error(body?.error || "Could not apply your X share boost.");
        }
        next = body;
      }
      state = next;
      persistState(state);
      renderStage(3, { bumpRank: true });
    } catch (err) {
      els.stage2Err.textContent = err?.message || "Could not apply your X share boost.";
      els.stage2Err.hidden = false;
    } finally {
      busy = false;
      els.shareXBtn.disabled = false;
    }
  }

  function downloadCardPng() {
    if (!state?.cusoCard) return;
    const card = state.cusoCard;
    const w = 1200;
    const h = 720;
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    // Background & crisp black frame
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, w, h);

    // Shadow offset
    ctx.fillStyle = "#000000";
    roundRect(ctx, 56, 56, w - 96, h - 96, 28);
    ctx.fill();

    // Card surface
    ctx.fillStyle = card.bg || "#FFD300";
    roundRect(ctx, 40, 40, w - 96, h - 96, 28);
    ctx.fill();
    ctx.lineWidth = 6;
    ctx.strokeStyle = "#000000";
    ctx.stroke();

    // Brand + rarity pill
    ctx.fillStyle = "#000000";
    ctx.font = '400 32px "Dela Gothic One", sans-serif';
    ctx.fillText("CMO.XYZ", 96, 122);

    const rarityText = `${card.rarity} · ${card.rarityPct}%`;
    ctx.font = '800 22px Inter, system-ui, sans-serif';
    const rw = ctx.measureText(rarityText).width + 44;
    ctx.fillStyle = "#ffffff";
    roundRect(ctx, w - 112 - rw, 86, rw, 48, 10);
    ctx.fill();
    ctx.lineWidth = 3;
    ctx.strokeStyle = "#000000";
    ctx.stroke();
    ctx.fillStyle = "#000000";
    ctx.fillText(rarityText, w - 112 - rw + 22, 118);

    // Copy
    ctx.font = '700 26px Inter, system-ui, sans-serif';
    ctx.fillStyle = "rgba(0,0,0,0.78)";
    ctx.fillText(`WAITLIST ${formatPos(state.position)}`, 96, 260);

    ctx.fillStyle = "#000000";
    ctx.font = '400 62px "Dela Gothic One", sans-serif';
    ctx.fillText(card.name, 96, 338);

    ctx.font = '600 28px Inter, system-ui, sans-serif';
    ctx.fillStyle = "rgba(0,0,0,0.84)";
    ctx.fillText(card.trait, 96, 396);

    // Footer divider & copy
    ctx.strokeStyle = "rgba(0,0,0,0.22)";
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(96, 560);
    ctx.lineTo(w - 112, 560);
    ctx.stroke();

    ctx.fillStyle = "#000000";
    ctx.font = '700 24px Inter, system-ui, sans-serif';
    ctx.fillText(`I pulled ${card.name} on CMO.XYZ`, 96, 608);
    ctx.textAlign = "right";
    ctx.fillText("cmo.xyz", w - 112, 608);
    ctx.textAlign = "left";

    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => {
      const targetH = 310;
      const ratio = img.naturalWidth && img.naturalHeight ? img.naturalWidth / img.naturalHeight : 0.8;
      const targetW = targetH * ratio;
      ctx.drawImage(img, w - 120 - targetW, 198, targetW, targetH);
      triggerDownload(canvas, `cmo-xyz-${card.id}-cuso.png`);
    };
    img.onerror = () => triggerDownload(canvas, `cmo-xyz-${card.id}-cuso.png`);
    img.src = `/assets/cuso/${card.id}-sticker.svg`;
  }

  function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  function triggerDownload(canvas, filename) {
    const a = document.createElement("a");
    a.href = canvas.toDataURL("image/png");
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  els.capsuleBtn?.addEventListener("click", handleDraw);
  els.openCapsuleBtn?.addEventListener("click", handleDraw);
  els.shareXBtn?.addEventListener("click", handleShareX);
  els.downloadCardBtn?.addEventListener("click", downloadCardPng);
  els.skipXBtn?.addEventListener("click", () => renderStage(3));
  els.viewCardAgainBtn?.addEventListener("click", () => renderStage(2));
  els.copyRefBtn?.addEventListener("click", async () => {
    const text = els.refUrl.textContent || "";
    try {
      await navigator.clipboard.writeText(text);
      els.copyRefBtn.textContent = "Copied";
    } catch {
      els.copyRefBtn.textContent = "Copy failed";
    }
    setTimeout(() => {
      els.copyRefBtn.textContent = "Copy link";
    }, 1500);
  });

  async function init() {
    if (isDemo) {
      state = {
        ok: true,
        referralCode: "founder413",
        status: "waitlist",
        position: demoStep === 1 ? 413 : demoStep === 2 ? 393 : 343,
        totalWaitlist: 413,
        cusoCard: demoStep >= 2 ? DEMO_CARD : null,
        sharedOnX: demoStep >= 3,
        referralCount: 0,
        totalBoost: demoStep === 1 ? 0 : demoStep === 2 ? 20 : 70,
      };
      renderStage(demoStep);
      return;
    }

    const code = (params.get("code") || "").trim();
    const cached = readCachedState(code);
    const effectiveCode = code || cached?.referralCode || "";

    if (!effectiveCode) {
      showMissing(
        "Join the waitlist first.",
        "Enter your email on CMO.XYZ to reserve your spot and draw your Cuso capsule.",
      );
      return;
    }

    if (cached && cached.referralCode?.toLowerCase() === effectiveCode.toLowerCase()) {
      state = cached;
      renderStage();
    }

    try {
      const res = await fetch(`/api/waitlist?code=${encodeURIComponent(effectiveCode)}`, {
        headers: { Accept: "application/json" },
      });
      const body = await res.json().catch(() => null);
      if (!res.ok || !body?.ok) {
        if (!state) {
          showMissing(
            "We could not find that spot.",
            body?.error || "Double-check your link or join the waitlist again.",
          );
        }
        return;
      }
      state = body;
      persistState(state);
      renderStage();
    } catch {
      if (!state) {
        showMissing(
          "Could not load your spot.",
          "Please refresh in a moment to check your waitlist position.",
        );
      }
    }
  }

  init();
})();
