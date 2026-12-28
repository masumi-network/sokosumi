(() => {
  const SESSION_KEY = "cmo_waitlist_state_v2";

  const SERIES_01_CARDS = [
    {
      id: "walking",
      number: "01/16",
      name: "Coffee-Run Cuso",
      rarity: "COMMON",
      rarityPct: 10,
      boost: 2,
      role: "OPS",
      art: "/assets/cuso/cards/walking.jpg",
      move: "Morning Standup Sprint",
      trait: "Publishes 3 posts before the founder wakes up.",
      stats: { reach: 62, hooks: 58, roas: 55, chaos: 68 },
    },
    {
      id: "friendly",
      number: "02/16",
      name: "Day-One Cuso",
      rarity: "COMMON",
      rarityPct: 10,
      boost: 2,
      role: "LAUNCH",
      art: "/assets/cuso/cards/friendly.jpg",
      move: "Soft-Launch Wave",
      trait: "Turns a bare landing page into an actual presence.",
      stats: { reach: 60, hooks: 64, roas: 58, chaos: 52 },
    },
    {
      id: "newsletter",
      number: "03/16",
      name: "Postman Cuso",
      rarity: "COMMON",
      rarityPct: 9,
      boost: 2,
      role: "EMAIL",
      art: "/assets/cuso/cards/newsletter.jpg",
      move: "48% Open Rate",
      trait: "Never lands in Promotions. Not once.",
      stats: { reach: 66, hooks: 69, roas: 64, chaos: 41 },
    },
    {
      id: "carousel",
      number: "04/16",
      name: "Slide-Deck Cuso",
      rarity: "COMMON",
      rarityPct: 8,
      boost: 2,
      role: "SOCIAL",
      art: "/assets/cuso/cards/carousel.jpg",
      move: "Swipe Trap",
      trait: "Slide 1 hooks them. Slide 7 closes the demo.",
      stats: { reach: 68, hooks: 74, roas: 59, chaos: 63 },
    },
    {
      id: "seo-miner",
      number: "05/16",
      name: "Keyword-Miner Cuso",
      rarity: "COMMON",
      rarityPct: 7,
      boost: 2,
      role: "SEO",
      art: "/assets/cuso/cards/seo-miner.jpg",
      move: "Long-Tail Strike",
      trait: "Finds high-intent keywords your rivals forgot existed.",
      stats: { reach: 72, hooks: 54, roas: 71, chaos: 38 },
    },
    {
      id: "pointing",
      number: "06/16",
      name: "Sniper-CTA Cuso",
      rarity: "UNCOMMON",
      rarityPct: 8,
      boost: 3,
      role: "CONVERSION",
      art: "/assets/cuso/cards/pointing.jpg",
      move: "Zero-Friction Funnel",
      trait: "Cuts 4 steps out of your landing page in one click.",
      stats: { reach: 71, hooks: 78, roas: 79, chaos: 55 },
    },
    {
      id: "researching",
      number: "07/16",
      name: "Spy-Glass Cuso",
      rarity: "UNCOMMON",
      rarityPct: 7,
      boost: 3,
      role: "INTEL",
      art: "/assets/cuso/cards/researching.jpg",
      move: "Competitor X-Ray",
      trait: "Already read all 5 of your rivals before lunch.",
      stats: { reach: 69, hooks: 76, roas: 75, chaos: 66 },
    },
    {
      id: "watching",
      number: "08/16",
      name: "Trend-Surfer Cuso",
      rarity: "UNCOMMON",
      rarityPct: 7,
      boost: 3,
      role: "TRENDS",
      art: "/assets/cuso/cards/watching.jpg",
      move: "48-Hour Head Start",
      trait: "Catches the breakout format while everyone else sleeps.",
      stats: { reach: 82, hooks: 79, roas: 68, chaos: 74 },
    },
    {
      id: "podcast",
      number: "09/16",
      name: "Hot-Mic Cuso",
      rarity: "UNCOMMON",
      rarityPct: 6,
      boost: 3,
      role: "CONTENT",
      art: "/assets/cuso/cards/podcast.jpg",
      move: "12 Clips from 1 Take",
      trait: "Turns one founder rant into two weeks of short-form.",
      stats: { reach: 80, hooks: 83, roas: 67, chaos: 72 },
    },
    {
      id: "idea",
      number: "10/16",
      name: "Mad-Scientist Cuso",
      rarity: "RARE",
      rarityPct: 6,
      boost: 5,
      role: "STRATEGY",
      art: "/assets/cuso/cards/idea.jpg",
      move: "30-Day Masterplan",
      trait: "Ships an entire month of campaigns before espresso.",
      stats: { reach: 84, hooks: 88, roas: 82, chaos: 85 },
    },
    {
      id: "thinking",
      number: "11/16",
      name: "Chessmaster Cuso",
      rarity: "RARE",
      rarityPct: 5,
      boost: 5,
      role: "GROWTH",
      art: "/assets/cuso/cards/thinking.jpg",
      move: "4-Week Checkmate",
      trait: "Turns one bare URL into a multi-channel rollout.",
      stats: { reach: 83, hooks: 85, roas: 89, chaos: 61 },
    },
    {
      id: "confused",
      number: "12/16",
      name: "Algo-Whisperer Cuso",
      rarity: "RARE",
      rarityPct: 5,
      boost: 5,
      role: "VIRAL",
      art: "/assets/cuso/cards/confused.jpg",
      move: "Feed Hijack",
      trait: "Decoded why that throwaway post went 10x overnight.",
      stats: { reach: 92, hooks: 90, roas: 78, chaos: 88 },
    },
    {
      id: "correct",
      number: "13/16",
      name: "ROAS-DJ Cuso",
      rarity: "EPIC",
      rarityPct: 4,
      boost: 8,
      role: "PAID ADS",
      art: "/assets/cuso/cards/correct.jpg",
      move: "4.8x Drop the Beat",
      trait: "Kills dead ad sets at midnight and doubles the winner.",
      stats: { reach: 91, hooks: 89, roas: 96, chaos: 84 },
    },
    {
      id: "growth-chef",
      number: "14/16",
      name: "Michelin-Chef Cuso",
      rarity: "EPIC",
      rarityPct: 4,
      boost: 8,
      role: "BRAND",
      art: "/assets/cuso/cards/growth-chef.jpg",
      move: "Let Him Cook",
      trait: "Zero cringe AI slop. Pure founder-grade taste.",
      stats: { reach: 90, hooks: 95, roas: 91, chaos: 86 },
    },
    {
      id: "angry",
      number: "15/16",
      name: "Deadline-Boss Cuso",
      rarity: "MYTHIC",
      rarityPct: 2,
      boost: 12,
      role: "EXECUTION",
      art: "/assets/cuso/cards/angry.jpg",
      move: "Zero Missed Days",
      trait: "Refuses to let your brand go quiet for even 24 hours.",
      stats: { reach: 96, hooks: 94, roas: 95, chaos: 99 },
    },
    {
      id: "golden-cmo",
      number: "16/16",
      name: "Golden-Crown Cuso",
      rarity: "MYTHIC",
      rarityPct: 2,
      boost: 12,
      role: "LEGENDARY",
      art: "/assets/cuso/cards/golden-cmo.jpg",
      move: "Category King",
      trait: "Replaces ten tabs and a $10k/mo agency in one screen.",
      stats: { reach: 99, hooks: 98, roas: 99, chaos: 92 },
    },
  ];

  const CARD_BY_ID = new Map(SERIES_01_CARDS.map((card) => [card.id, card]));

  const els = {
    rankChip: document.getElementById("rankChip"),
    rankNum: document.getElementById("rankNum"),
    rankDelta: document.getElementById("rankDelta"),
    stageLoading: document.getElementById("stageLoading"),
    ticketOverlay: document.getElementById("ticketOverlay"),
    ticketCardWrap: document.getElementById("ticketCardWrap"),
    ticketNumber: document.getElementById("ticketNumber"),
    ticketAhead: document.getElementById("ticketAhead"),
    ticketProgress: document.getElementById("ticketProgress"),
    ticketCloseBtn: document.getElementById("ticketCloseBtn"),
    ticketCopyBtn: document.getElementById("ticketCopyBtn"),
    ticketDrawBtn: document.getElementById("ticketDrawBtn"),
    loadingTitle: document.getElementById("loadingTitle"),
    loadingText: document.getElementById("loadingText"),
    loadingCta: document.getElementById("loadingCta"),
    stage1: document.getElementById("stage1"),
    s1Pos: document.getElementById("s1Pos"),
    s1RefBadge: document.getElementById("s1RefBadge"),
    capsuleBtn: document.getElementById("capsuleBtn"),
    openCapsuleBtn: document.getElementById("openCapsuleBtn"),
    stage1Err: document.getElementById("stage1Err"),
    stage2: document.getElementById("stage2"),
    s2Meta: document.getElementById("s2Meta"),
    s2Title: document.getElementById("s2Title"),
    s2Lead: document.getElementById("s2Lead"),
    tcgTilt: document.getElementById("tcgTilt"),
    shareCard: document.getElementById("shareCard"),
    cardEdition: document.getElementById("cardEdition"),
    cardRole: document.getElementById("cardRole"),
    cardRarity: document.getElementById("cardRarity"),
    cardName: document.getElementById("cardName"),
    cardBoost: document.getElementById("cardBoost"),
    cardImg: document.getElementById("cardImg"),
    cardArtTag: document.getElementById("cardArtTag"),
    cardMove: document.getElementById("cardMove"),
    cardTrait: document.getElementById("cardTrait"),
    statReachVal: document.getElementById("statReachVal"),
    statReachBar: document.getElementById("statReachBar"),
    statHooksVal: document.getElementById("statHooksVal"),
    statHooksBar: document.getElementById("statHooksBar"),
    statRoasVal: document.getElementById("statRoasVal"),
    statRoasBar: document.getElementById("statRoasBar"),
    statChaosVal: document.getElementById("statChaosVal"),
    statChaosBar: document.getElementById("statChaosBar"),
    cardPos: document.getElementById("cardPos"),
    cardPwr: document.getElementById("cardPwr"),
    shareXBtn: document.getElementById("shareXBtn"),
    downloadCardBtn: document.getElementById("downloadCardBtn"),
    toggleDeckBtn: document.getElementById("toggleDeckBtn"),
    skipXBtn: document.getElementById("skipXBtn"),
    deckDrawer: document.getElementById("deckDrawer"),
    deckHint: document.getElementById("deckHint"),
    deckGrid: document.getElementById("deckGrid"),
    stage2Err: document.getElementById("stage2Err"),
    stage3: document.getElementById("stage3"),
    s3Meta: document.getElementById("s3Meta"),
    s3Pos: document.getElementById("s3Pos"),
    s3MiniCard: document.getElementById("s3MiniCard"),
    s3CardThumb: document.getElementById("s3CardThumb"),
    s3CardName: document.getElementById("s3CardName"),
    s3CardRarity: document.getElementById("s3CardRarity"),
    s3CardMeta: document.getElementById("s3CardMeta"),
    refUrl: document.getElementById("refUrl"),
    copyRefBtn: document.getElementById("copyRefBtn"),
    s3RefCount: document.getElementById("s3RefCount"),
    s3TotalBoost: document.getElementById("s3TotalBoost"),
    viewCardAgainBtn: document.getElementById("viewCardAgainBtn"),
  };

  const params = new URLSearchParams(window.location.search);
  const isDemo = params.get("demo") === "1";
  const demoStep = Number(params.get("step") || "1");
  const demoCardParam = (params.get("card") || "golden-cmo").trim().toLowerCase();
  const DEMO_CARD = CARD_BY_ID.get(demoCardParam) || CARD_BY_ID.get("golden-cmo");

  let state = null;
  let busy = false;
  let ticketAutoTimer = null;
  let ticketShownForCode = null;
  const TICKET_AUTO_MS = 4800;

  function ticketSeenKey(code) {
    return `cmo_wl_ticket_seen_${String(code || "demo").toLowerCase()}`;
  }

  function hasSeenTicket(code) {
    if (params.get("ticket") === "1" || (isDemo && demoStep === 1)) return false;
    try {
      return window.sessionStorage.getItem(ticketSeenKey(code)) === "1";
    } catch {
      return false;
    }
  }

  function markTicketSeen(code) {
    try {
      window.sessionStorage.setItem(ticketSeenKey(code), "1");
    } catch {}
  }

  function clearTicketTimer() {
    if (ticketAutoTimer) {
      clearTimeout(ticketAutoTimer);
      ticketAutoTimer = null;
    }
    els.ticketProgress?.classList.remove("is-running");
  }

  function dismissTicketOverlay() {
    clearTicketTimer();
    if (!els.ticketOverlay || els.ticketOverlay.hidden) return;
    if (state?.referralCode) markTicketSeen(state.referralCode);
    els.ticketOverlay.classList.add("is-leaving");
    document.body.classList.remove("has-ticket-overlay");
    window.setTimeout(() => {
      if (!els.ticketOverlay) return;
      els.ticketOverlay.hidden = true;
      els.ticketOverlay.classList.remove("is-leaving", "is-open");
    }, 280);
  }

  function animateTicketNumber(target) {
    if (!els.ticketNumber) return;
    const goal = Math.max(1, Number(target) || 1);
    const reduced =
      window.matchMedia &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduced || goal <= 1) {
      els.ticketNumber.textContent = goal.toLocaleString("en-US");
      return;
    }
    const start = Math.max(1, Math.floor(goal * 0.45));
    const startTime = performance.now();
    const duration = 680;
    function step(now) {
      const t = Math.min(1, (now - startTime) / duration);
      const eased = 1 - (1 - t) ** 3;
      const current = Math.round(start + (goal - start) * eased);
      els.ticketNumber.textContent = current.toLocaleString("en-US");
      if (t < 1) requestAnimationFrame(step);
    }
    requestAnimationFrame(step);
  }

  function maybeShowTicketOverlay() {
    if (!state || !els.ticketOverlay) return;
    const code = state.referralCode || "demo";
    if (ticketShownForCode === code) return;
    if (hasSeenTicket(code)) return;
    ticketShownForCode = code;
    markTicketSeen(code);

    const pos = Math.max(1, Number(state.position) || 1);
    const ahead = Math.max(0, pos - 1);
    if (els.ticketAhead) {
      els.ticketAhead.textContent =
        ahead === 0
          ? "You're #1 in line"
          : `${ahead.toLocaleString("en-US")} ahead`;
    }
    animateTicketNumber(pos);

    els.ticketOverlay.hidden = false;
    els.ticketOverlay.classList.remove("is-leaving");
    void els.ticketOverlay.offsetWidth;
    els.ticketOverlay.classList.add("is-open");
    document.body.classList.add("has-ticket-overlay");

    clearTicketTimer();
    const keepOpenForPreview = params.get("ticket") === "hold";
    if (!keepOpenForPreview) {
      if (els.ticketProgress) {
        els.ticketProgress.classList.remove("is-running");
        void els.ticketProgress.offsetWidth;
        els.ticketProgress.classList.add("is-running");
      }
      ticketAutoTimer = window.setTimeout(dismissTicketOverlay, TICKET_AUTO_MS);
    }
  }

  function hydrateCard(rawCard) {
    if (!rawCard) return null;
    const base = CARD_BY_ID.get(rawCard.id) || SERIES_01_CARDS[0];
    return {
      ...base,
      ...rawCard,
      stats: rawCard.stats || base.stats,
      art: rawCard.art || base.art,
      move: rawCard.move || base.move,
      role: rawCard.role || base.role,
      number: rawCard.number || base.number,
    };
  }

  function powerScore(card) {
    const s = card?.stats || { reach: 60, hooks: 60, roas: 60, chaos: 60 };
    return (s.reach || 0) + (s.hooks || 0) + (s.roas || 0) + (s.chaos || 0);
  }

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

  function renderCard(cardOverride) {
    const card = hydrateCard(cardOverride || state?.cusoCard);
    if (!card) return;
    const rarityKey = String(card.rarity || "COMMON").toLowerCase();
    els.shareCard.dataset.rarity = rarityKey;
    els.cardEdition.textContent = `CARD #${card.number}`;
    els.cardRole.textContent = card.role;
    els.cardRarity.textContent = `${card.rarity} · ${card.rarityPct}%`;
    els.cardName.textContent = card.name;
    els.cardBoost.textContent = `+${card.boost} SPOTS`;
    els.cardImg.src = card.art;
    els.cardImg.alt = card.name;
    els.cardArtTag.textContent = card.role;
    els.cardMove.textContent = card.move;
    els.cardTrait.textContent = card.trait;

    const s = card.stats;
    els.statReachVal.textContent = String(s.reach);
    els.statReachBar.style.width = `${s.reach}%`;
    els.statHooksVal.textContent = String(s.hooks);
    els.statHooksBar.style.width = `${s.hooks}%`;
    els.statRoasVal.textContent = String(s.roas);
    els.statRoasBar.style.width = `${s.roas}%`;
    els.statChaosVal.textContent = String(s.chaos);
    els.statChaosBar.style.width = `${s.chaos}%`;

    els.cardPos.textContent = `WAITLIST ${formatPos(state?.position)}`;
    els.cardPwr.textContent = `PWR ${powerScore(card)}`;
  }

  function renderDeckGrid() {
    if (!els.deckGrid) return;
    const ownedId = state?.cusoCard?.id || "";
    els.deckHint.textContent = isDemo
      ? "Demo mode: click any card to preview it."
      : "Every waitlist signup gets one Cuso card.";
    els.deckGrid.innerHTML = "";
    for (const card of SERIES_01_CARDS) {
      const tile = document.createElement(isDemo ? "button" : "div");
      if (isDemo) tile.type = "button";
      const isOwned = card.id === ownedId;
      tile.className = `deck-tile${isOwned ? " is-owned" : ""}${isDemo ? " is-clickable" : ""}`;
      const rarityKey = card.rarity.toLowerCase();
      tile.innerHTML = `
        <img class="deck-tile__img" src="${card.art}" alt="${card.name}" loading="lazy" />
        <span class="deck-tile__badge" data-rarity="${rarityKey}">${card.rarity}</span>
        ${isOwned ? '<span class="deck-tile__owned">YOURS</span>' : ""}
        <div class="deck-tile__meta">
          <span class="deck-tile__name">${card.name}</span>
          <span class="deck-tile__sub">#${card.number} · PWR ${powerScore(card)} · +${card.boost}</span>
        </div>
      `;
      if (isDemo) {
        tile.addEventListener("click", () => {
          state = {
            ...state,
            cusoCard: card,
            cardBoost: card.boost,
            totalBoost: (state.xBoost || 0) + card.boost,
          };
          renderStage(2, { animateCard: true });
          els.shareCard.scrollIntoView({ behavior: "smooth", block: "center" });
        });
      }
      els.deckGrid.appendChild(tile);
    }
  }

  function renderStage(forcedStep, { animateCard = false, bumpRank = false } = {}) {
    if (!state) return;
    if (state.cusoCard) state.cusoCard = hydrateCard(state.cusoCard);
    updateRankChip(bumpRank);

    const step =
      forcedStep ||
      (!state.cusoCard ? 1 : !state.sharedOnX ? 2 : 3);

    if (step === 1) {
      els.s1Pos.textContent = formatPos(state.position);
      if (els.s1RefBadge) {
        els.s1RefBadge.hidden = !state.referredBy;
      }
      showPanel(els.stage1);
      maybeShowTicketOverlay();
      return;
    }

    if (step === 2) {
      const card = hydrateCard(state.cusoCard || DEMO_CARD);
      renderCard(card);
      renderDeckGrid();
      els.s2Meta.textContent = `Step 2 of 3 · +${card.boost} spots unlocked`;
      els.s2Title.textContent = `You got ${card.name}.`;
      els.s2Lead.innerHTML = state.sharedOnX
        ? `You already unlocked your <strong>+50 spots</strong> X boost. Download your card or share it anytime.`
        : `Share your card on X to jump another <strong>50 spots</strong>, or skip ahead.`;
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
    const card = hydrateCard(state.cusoCard);
    if (card && els.s3MiniCard) {
      els.s3MiniCard.hidden = false;
      els.s3CardThumb.src = card.art;
      els.s3CardThumb.alt = card.name;
      els.s3CardName.textContent = card.name;
      els.s3CardRarity.textContent = card.rarity;
      els.s3CardMeta.textContent = `#${card.number} · PWR ${powerScore(card)} · +${card.boost} spots locked`;
    }
    const count = state.referralCount || 0;
    els.s3RefCount.textContent =
      count === 1 ? "1 friend joined" : `${count} friends joined`;
    if (els.s3TotalBoost) {
      els.s3TotalBoost.textContent = `+${state.totalBoost || 0} total spots climbed`;
    }
    showPanel(els.stage3);
  }

  function showMissing(title, text) {
    els.loadingTitle.textContent = title;
    els.loadingText.textContent = text;
    els.loadingCta.hidden = false;
    showPanel(els.stageLoading);
  }

  // Interactive 3D tilt + holographic specular glare
  const prefersReduced =
    window.matchMedia &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (!prefersReduced && els.tcgTilt && els.shareCard) {
    els.tcgTilt.addEventListener("pointermove", (ev) => {
      if (ev.pointerType === "touch") return;
      const rect = els.tcgTilt.getBoundingClientRect();
      const px = Math.min(1, Math.max(0, (ev.clientX - rect.left) / rect.width));
      const py = Math.min(1, Math.max(0, (ev.clientY - rect.top) / rect.height));
      const rotY = (px - 0.5) * 16;
      const rotX = (0.5 - py) * 14;
      els.tcgTilt.style.transform = `rotateX(${rotX.toFixed(2)}deg) rotateY(${rotY.toFixed(2)}deg)`;
      els.shareCard.style.setProperty("--mx", `${(px * 100).toFixed(1)}%`);
      els.shareCard.style.setProperty("--my", `${(py * 100).toFixed(1)}%`);
    });
    els.tcgTilt.addEventListener("pointerleave", () => {
      els.tcgTilt.style.transform = "rotateX(0deg) rotateY(0deg)";
      els.shareCard.style.setProperty("--mx", "50%");
      els.shareCard.style.setProperty("--my", "30%");
    });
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

    const minDelay = new Promise((resolve) => setTimeout(resolve, 640));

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
          throw new Error(body?.error || "Could not draw your card. Please try again.");
        }
        next = body;
      }
      state = next;
      persistState(state);
      renderStage(2, { animateCard: true, bumpRank: true });
    } catch (err) {
      els.stage1Err.textContent = err?.message || "Could not draw your card. Please try again.";
      els.stage1Err.hidden = false;
    } finally {
      busy = false;
      els.openCapsuleBtn.disabled = false;
      els.capsuleBtn.disabled = false;
    }
  }

  async function handleShareX() {
    if (busy || !state) return;
    const card = hydrateCard(state.cusoCard || DEMO_CARD);
    const link = inviteLinkFor(state.referralCode);
    const tweetText = `I got ${card.name} on the @cmo_xyz waitlist! Join with my invite link and we both jump +25 spots:`;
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

  // High-res 1200x675 X-feed showcase PNG export with the actual TCG card + artwork + stats
  function downloadCardPng() {
    const card = hydrateCard(state?.cusoCard);
    if (!card) return;
    const rarityKey = card.rarity.toLowerCase();
    const isDark = rarityKey === "epic" || rarityKey === "mythic";
    const w = 1200;
    const h = 675;
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const palette = {
      common: { frameA: "#F0EDE5", frameB: "#D6D1C4", surface: "#FFFDF8", panel: "#F3EFE5", ink: "#111111", muted: "#55525C", barA: "#222222", barB: "#5C5966", pillBg: "#E7E3D8", pillFg: "#111111", stageA: "#FAF8F4", stageB: "#EEEAE0" },
      uncommon: { frameA: "#FF51FF", frameB: "#D926D9", surface: "#FFFAFF", panel: "#FCEEFF", ink: "#111111", muted: "#554B5D", barA: "#FF51FF", barB: "#9D1CFF", pillBg: "#FF51FF", pillFg: "#000000", stageA: "#FFF4FE", stageB: "#FCE4FB" },
      rare: { frameA: "#FFE54D", frameB: "#F5A600", surface: "#FFFDF2", panel: "#FFF6C9", ink: "#111111", muted: "#5A4F38", barA: "#FFB800", barB: "#FF6400", pillBg: "#FFD300", pillFg: "#000000", stageA: "#FFFBF0", stageB: "#FFF2C2" },
      epic: { frameA: "#FF51FF", frameB: "#7D2EFF", surface: "#13101A", panel: "#1F192B", ink: "#FFFFFF", muted: "#BDB5CE", barA: "#FF51FF", barB: "#FFD300", pillBg: "#FF51FF", pillFg: "#000000", stageA: "#100D17", stageB: "#1C142B" },
      mythic: { frameA: "#FFD300", frameB: "#FF51FF", surface: "#0F0D14", panel: "#1B1526", ink: "#FFFFFF", muted: "#D4CCE2", barA: "#FF6400", barB: "#FFD300", pillBg: "#FFD300", pillFg: "#000000", stageA: "#0C0A10", stageB: "#1E1422" },
    }[rarityKey] || {};

    // Backdrop
    const bgGrad = ctx.createLinearGradient(0, 0, w, h);
    bgGrad.addColorStop(0, palette.stageA);
    bgGrad.addColorStop(1, palette.stageB);
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, w, h);

    // Subtle halftone dots on right side
    ctx.fillStyle = isDark ? "rgba(255,255,255,0.06)" : "rgba(17,17,17,0.05)";
    for (let x = 520; x < w; x += 24) {
      for (let y = 24; y < h; y += 24) {
        ctx.beginPath();
        ctx.arc(x, y, 2, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // Left vertical TCG card (420 x 596)
    const cx = 56;
    const cy = 40;
    const cw = 420;
    const ch = 595;

    // Hard drop shadow
    ctx.fillStyle = isDark ? palette.frameA : "#000000";
    roundRect(ctx, cx + 10, cy + 10, cw, ch, 22);
    ctx.fill();

    // Outer rarity frame
    const frameGrad = ctx.createLinearGradient(cx, cy, cx + cw, cy + ch);
    frameGrad.addColorStop(0, palette.frameA);
    frameGrad.addColorStop(1, palette.frameB);
    ctx.fillStyle = frameGrad;
    roundRect(ctx, cx, cy, cw, ch, 22);
    ctx.fill();
    ctx.lineWidth = 4;
    ctx.strokeStyle = "#000000";
    ctx.stroke();

    // Inner card plate
    const ix = cx + 13;
    const iy = cy + 13;
    const iw = cw - 26;
    const ih = ch - 26;
    ctx.fillStyle = palette.surface;
    roundRect(ctx, ix, iy, iw, ih, 14);
    ctx.fill();
    ctx.lineWidth = 3;
    ctx.strokeStyle = "#000000";
    ctx.stroke();

    // Header row inside card
    ctx.fillStyle = palette.muted;
    ctx.font = '800 12px ui-monospace, Menlo, monospace';
    ctx.fillText(`CARD #${card.number}`, ix + 16, iy + 28);

    const rarityLabel = `${card.rarity} · ${card.rarityPct}%`;
    ctx.font = '900 11px Inter, system-ui, sans-serif';
    const rbw = ctx.measureText(rarityLabel).width + 18;
    ctx.fillStyle = palette.pillBg;
    roundRect(ctx, ix + iw - 16 - rbw, iy + 12, rbw, 22, 5);
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = "#000000";
    ctx.stroke();
    ctx.fillStyle = palette.pillFg;
    ctx.fillText(rarityLabel, ix + iw - 16 - rbw + 9, iy + 27);

    // Card title
    ctx.fillStyle = palette.ink;
    ctx.font = '400 22px "Dela Gothic One", sans-serif';
    ctx.fillText(card.name, ix + 16, iy + 60);

    // Art window placeholder + draw image after load
    const ax = ix + 16;
    const ay = iy + 74;
    const aw = iw - 32;
    const ah = 246;

    // Ability box
    const bx = ix + 16;
    const by = ay + ah + 14;
    const bw = iw - 32;
    const bh = 74;
    ctx.fillStyle = palette.panel;
    roundRect(ctx, bx, by, bw, bh, 9);
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = isDark ? "rgba(255,255,255,0.14)" : "rgba(17,17,17,0.14)";
    ctx.stroke();

    ctx.fillStyle = palette.muted;
    ctx.font = '800 10px Inter, system-ui, sans-serif';
    ctx.fillText("SIGNATURE MOVE", bx + 12, by + 21);
    ctx.fillStyle = palette.ink;
    ctx.font = '800 14px Inter, system-ui, sans-serif';
    ctx.textAlign = "right";
    ctx.fillText(card.move, bx + bw - 12, by + 22);
    ctx.textAlign = "left";
    ctx.fillStyle = palette.muted;
    ctx.font = '600 12.5px Inter, system-ui, sans-serif';
    wrapCanvasText(ctx, card.trait, bx + 12, by + 44, bw - 24, 17);

    // 4 Stat bars
    const statList = [
      ["REACH", card.stats.reach],
      ["HOOKS", card.stats.hooks],
      ["ROAS", card.stats.roas],
      ["CHAOS", card.stats.chaos],
    ];
    const syBase = by + bh + 16;
    const colW = (bw - 18) / 2;
    statList.forEach(([label, val], idx) => {
      const col = idx % 2;
      const row = Math.floor(idx / 2);
      const sx = bx + col * (colW + 18);
      const sy = syBase + row * 40;
      ctx.fillStyle = palette.muted;
      ctx.font = '800 11px Inter, system-ui, sans-serif';
      ctx.fillText(label, sx, sy + 12);
      ctx.fillStyle = palette.ink;
      ctx.font = '800 13px ui-monospace, Menlo, monospace';
      ctx.textAlign = "right";
      ctx.fillText(String(val), sx + colW, sy + 12);
      ctx.textAlign = "left";

      ctx.fillStyle = palette.panel;
      roundRect(ctx, sx, sy + 18, colW, 9, 4);
      ctx.fill();
      const fillGrad = ctx.createLinearGradient(sx, sy, sx + colW, sy);
      fillGrad.addColorStop(0, palette.barA);
      fillGrad.addColorStop(1, palette.barB);
      ctx.fillStyle = fillGrad;
      roundRect(ctx, sx, sy + 18, Math.max(8, (colW * val) / 100), 9, 4);
      ctx.fill();
    });

    // Card footer
    ctx.strokeStyle = isDark ? "rgba(255,255,255,0.16)" : "rgba(17,17,17,0.14)";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(bx, iy + ih - 36);
    ctx.lineTo(bx + bw, iy + ih - 36);
    ctx.stroke();

    ctx.fillStyle = palette.muted;
    ctx.font = '800 11px ui-monospace, Menlo, monospace';
    ctx.fillText(`WAITLIST ${formatPos(state?.position)}`, bx, iy + ih - 14);
    ctx.fillStyle = palette.ink;
    ctx.textAlign = "center";
    ctx.fillText(`PWR ${powerScore(card)}`, ix + iw / 2, iy + ih - 14);
    ctx.textAlign = "right";
    ctx.font = '400 12px "Dela Gothic One", sans-serif';
    ctx.fillText("CMO.XYZ", bx + bw, iy + ih - 14);
    ctx.textAlign = "left";

    // Right Editorial Announcement Panel
    const rx = 532;
    ctx.fillStyle = isDark ? "#FFD300" : "#111111";
    ctx.font = '400 28px "Dela Gothic One", sans-serif';
    ctx.fillText("CMO.XYZ", rx, 118);

    // Rarity pill on right
    const rightBadge = `${card.rarity} · +${card.boost} SPOTS`;
    ctx.font = '800 15px Inter, system-ui, sans-serif';
    const badgeW = ctx.measureText(rightBadge).width + 28;
    ctx.fillStyle = "#FF51FF";
    roundRect(ctx, rx, 146, badgeW, 36, 8);
    ctx.fill();
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = "#000000";
    ctx.stroke();
    ctx.fillStyle = "#000000";
    ctx.fillText(rightBadge, rx + 14, 170);

    // Big headline
    ctx.fillStyle = isDark ? "#FFFFFF" : "#111111";
    ctx.font = '400 50px "Dela Gothic One", sans-serif';
    wrapCanvasText(ctx, `I got ${card.name}.`, rx, 254, w - rx - 60, 62);

    ctx.fillStyle = isDark ? "#CBC3DA" : "#4E4B55";
    ctx.font = '600 23px Inter, system-ui, sans-serif';
    wrapCanvasText(ctx, `"${card.trait}"`, rx, 398, w - rx - 60, 34);

    // Waitlist rank & power strip
    ctx.fillStyle = isDark ? "#1B1626" : "#FFFFFF";
    roundRect(ctx, rx, 486, w - rx - 60, 76, 12);
    ctx.fill();
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = isDark ? "#FF51FF" : "#111111";
    ctx.stroke();

    ctx.fillStyle = isDark ? "#FFFFFF" : "#111111";
    ctx.font = '800 22px Inter, system-ui, sans-serif';
    ctx.fillText(
      `Waitlist ${formatPos(state?.position)}   ·   Power ${powerScore(card)}   ·   ${card.role}`,
      rx + 24,
      532,
    );

    ctx.fillStyle = isDark ? "#A9A0BC" : "#5B5864";
    ctx.font = '700 18px Inter, system-ui, sans-serif';
    ctx.fillText("Open your Cuso card pack at www.cmo.xyz", rx, 610);

    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => {
      ctx.save();
      roundRect(ctx, ax, ay, aw, ah, 10);
      ctx.clip();
      // Cover-fit image into 4:3 frame
      const scale = Math.max(aw / img.naturalWidth, ah / img.naturalHeight);
      const dw = img.naturalWidth * scale;
      const dh = img.naturalHeight * scale;
      ctx.drawImage(img, ax + (aw - dw) / 2, ay + (ah - dh) / 2, dw, dh);
      ctx.restore();
      ctx.lineWidth = 3;
      ctx.strokeStyle = "#000000";
      roundRect(ctx, ax, ay, aw, ah, 10);
      ctx.stroke();
      triggerDownload(canvas, `cmo-xyz-${card.id}-cuso-card.png`);
    };
    img.onerror = () => triggerDownload(canvas, `cmo-xyz-${card.id}-cuso-card.png`);
    img.src = card.art;
  }

  function wrapCanvasText(ctx, text, x, y, maxWidth, lineHeight) {
    const words = String(text || "").split(/\s+/);
    let line = "";
    let curY = y;
    for (const word of words) {
      const next = line ? `${line} ${word}` : word;
      if (ctx.measureText(next).width > maxWidth && line) {
        ctx.fillText(line, x, curY);
        line = word;
        curY += lineHeight;
      } else {
        line = next;
      }
    }
    if (line) ctx.fillText(line, x, curY);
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

  els.ticketCloseBtn?.addEventListener("click", dismissTicketOverlay);
  els.ticketDrawBtn?.addEventListener("click", dismissTicketOverlay);
  els.ticketOverlay?.addEventListener("click", (ev) => {
    if (ev.target === els.ticketOverlay) dismissTicketOverlay();
  });
  els.ticketCardWrap?.addEventListener("mouseenter", clearTicketTimer);
  els.ticketCopyBtn?.addEventListener("click", async () => {
    clearTicketTimer();
    const link = inviteLinkFor(state?.referralCode || "");
    try {
      await navigator.clipboard.writeText(link);
      els.ticketCopyBtn.textContent = "Copied!";
    } catch {
      els.ticketCopyBtn.textContent = "Copy failed";
    }
    window.setTimeout(() => {
      if (els.ticketCopyBtn) els.ticketCopyBtn.textContent = "Copy invite link";
    }, 1600);
  });
  document.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape" && els.ticketOverlay && !els.ticketOverlay.hidden) {
      dismissTicketOverlay();
    }
  });

  els.capsuleBtn?.addEventListener("click", handleDraw);
  els.openCapsuleBtn?.addEventListener("click", handleDraw);
  els.shareXBtn?.addEventListener("click", handleShareX);
  els.downloadCardBtn?.addEventListener("click", downloadCardPng);
  els.skipXBtn?.addEventListener("click", () => renderStage(3));
  els.viewCardAgainBtn?.addEventListener("click", () => renderStage(2));
  els.toggleDeckBtn?.addEventListener("click", () => {
    if (!els.deckDrawer) return;
    const nextOpen = els.deckDrawer.hidden;
    els.deckDrawer.hidden = !nextOpen;
    els.toggleDeckBtn.setAttribute("aria-expanded", String(nextOpen));
    els.toggleDeckBtn.textContent = nextOpen
      ? "Hide all 16 Cuso cards"
      : "See all 16 Cuso cards";
    if (nextOpen) {
      renderDeckGrid();
      els.deckDrawer.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
  });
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
        cardBoost: demoStep >= 2 ? DEMO_CARD.boost : 0,
        xBoost: demoStep >= 3 ? 50 : 0,
        totalBoost:
          demoStep === 1 ? 0 : demoStep === 2 ? DEMO_CARD.boost : DEMO_CARD.boost + 50,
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
        "Enter your email on CMO.XYZ to reserve your spot and draw your Cuso card.",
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
