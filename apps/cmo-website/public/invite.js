(() => {
  const els = {
    loading: document.getElementById("vipLoading"),
    statusTitle: document.getElementById("vipStatusTitle"),
    statusText: document.getElementById("vipStatusText"),
    statusCta: document.getElementById("vipStatusCta"),
    ready: document.getElementById("vipReady"),
    inviterFace: document.getElementById("inviterFace"),
    inviterHeading: document.getElementById("inviterHeading"),
    inviterRole: document.getElementById("inviterRole"),
    inviteeName: document.getElementById("inviteeName"),
    vipLead: document.getElementById("vipLead"),
    vipReserved: document.getElementById("vipReserved"),
    vipSkipCount: document.getElementById("vipSkipCount"),
    vipNote: document.getElementById("vipNote"),
    claimBtn: document.getElementById("claimBtn"),
    vipErr: document.getElementById("vipErr"),
  };

  const params = new URLSearchParams(window.location.search);
  const isDemo = params.get("demo") === "1";
  const token = (params.get("token") || "").trim();

  function syncCusoDark() {
    const dark = document.documentElement.dataset.theme === "dark";
    for (const img of document.querySelectorAll("[data-cuso-pose]")) {
      const pose = img.dataset.cusoPose;
      img.src = `/assets/cuso/${pose}-${dark ? "gs-dark" : "gs"}.svg`;
    }
  }
  syncCusoDark();
  new MutationObserver(syncCusoDark).observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-theme"],
  });

  function showInvalid(title, message) {
    els.statusTitle.textContent = title;
    els.statusText.textContent = message;
    els.statusCta.hidden = false;
    els.loading.classList.add("is-active");
    els.ready.classList.remove("is-active");
  }

  function renderInvite(data) {
    const firstName = (data.name || "Friend").trim();
    const inviterName = (data.invitedBy || "Patrick Tobler").trim();
    const inviterFirst = inviterName.split(/\s+/)[0] || inviterName;
    const role = (data.inviterRole || "Co-founder, CMO.XYZ").trim();

    els.inviterFace.src = data.inviterAvatar || "/assets/patrick-tobler.webp";
    els.inviterFace.alt = inviterName;
    els.inviterHeading.textContent = `${inviterName} invited you`;
    els.inviterRole.textContent = role;
    els.inviteeName.textContent = firstName;
    els.vipLead.textContent = `${inviterFirst} set aside a private seat for you on CMO.XYZ, including your first month completely free.`;
    els.vipReserved.textContent = `Reserved for ${firstName}`;

    if (typeof data.totalWaitlist === "number" && data.totalWaitlist >= 25) {
      els.vipSkipCount.textContent = `Skip ${data.totalWaitlist}+ in line`;
    } else {
      els.vipSkipCount.textContent = "Skip the waitlist";
    }

    if (data.vipNote) {
      els.vipNote.textContent = data.vipNote;
      els.vipNote.hidden = false;
    } else {
      els.vipNote.hidden = true;
    }

    els.loading.classList.remove("is-active");
    els.ready.classList.add("is-active");
  }

  els.claimBtn?.addEventListener("click", async () => {
    els.claimBtn.disabled = true;
    els.claimBtn.textContent = "Opening CMO.XYZ...";
    els.vipErr.hidden = true;

    if (isDemo) {
      window.location.assign("https://app.cmo.xyz/signup");
      return;
    }

    try {
      const res = await fetch("/api/invite", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ token }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok || !body?.ok) {
        throw new Error(body?.error || "Could not claim your invitation. Please try again.");
      }
      window.location.assign(body.redirectUrl || "https://app.cmo.xyz/signup");
    } catch (err) {
      els.vipErr.textContent = err?.message || "Could not claim your invitation. Please try again.";
      els.vipErr.hidden = false;
      els.claimBtn.disabled = false;
      els.claimBtn.textContent = "Claim my free month →";
    }
  });

  async function init() {
    if (isDemo) {
      renderInvite({
        name: "Alex",
        invitedBy: "Patrick Tobler",
        inviterRole: "Co-founder, CMO.XYZ",
        inviterAvatar: "/assets/patrick-tobler.webp",
        vipNote: "",
        totalWaitlist: 412,
      });
      return;
    }

    if (!token) {
      showInvalid(
        "Invitation link required.",
        "This page requires a personal invitation link from the CMO.XYZ team.",
      );
      return;
    }

    try {
      const res = await fetch(`/api/invite?token=${encodeURIComponent(token)}`, {
        headers: { Accept: "application/json" },
      });
      const body = await res.json().catch(() => null);
      if (!res.ok || !body?.ok) {
        showInvalid(
          "This invite is no longer active.",
          body?.error || "Ask the person who invited you for a fresh link, or join the waitlist.",
        );
        return;
      }
      renderInvite(body);
    } catch {
      showInvalid(
        "Could not verify your invite.",
        "Please refresh in a moment or reach out to the CMO.XYZ team.",
      );
    }
  }

  init();
})();
