(() => {
  const CTRL_RE = /[\u0000-\u001f\u007f]/;
  const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  const DOMAIN_RE =
    /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]{2,59})$/i;
  const REF_CODE_RE = /^[a-z0-9_-]{4,64}$/i;
  const REF_STORAGE_KEY = "cmo_waitlist_ref_v1";
  const STATE_STORAGE_KEY = "cmo_waitlist_state_v2";

  function captureReferralCode() {
    try {
      const search = window.location?.search || "";
      const ref = new URLSearchParams(search).get("ref")?.trim() || "";
      if (ref && REF_CODE_RE.test(ref)) {
        window.sessionStorage?.setItem(REF_STORAGE_KEY, ref);
        return ref;
      }
      const saved = window.sessionStorage?.getItem(REF_STORAGE_KEY) || "";
      return saved && REF_CODE_RE.test(saved) ? saved : "";
    } catch {
      return "";
    }
  }

  captureReferralCode();

  function isValidEmail(email) {
    return Boolean(
      email && email.length <= 320 && !CTRL_RE.test(email) && EMAIL_RE.test(email),
    );
  }

  function isValidWebsite(raw) {
    if (!raw) return true;
    if (raw.length > 2048 || CTRL_RE.test(raw)) return false;
    const candidate = /^https?:\/\//i.test(raw) ? raw : `https://${raw.replace(/^\/+/, "")}`;
    try {
      const parsed = new URL(candidate);
      if (parsed.username || parsed.password) return false;
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
      return DOMAIN_RE.test(parsed.hostname);
    } catch {
      return false;
    }
  }

  function linkError(input, shown) {
    if (!input) return;
    const errorId = input.dataset?.error;
    if (!errorId) return;
    const ids = (input.getAttribute("aria-describedby") || "")
      .split(/\s+/)
      .filter((id) => id && id !== errorId);
    if (shown) ids.push(errorId);
    if (ids.length) input.setAttribute("aria-describedby", ids.join(" "));
    else input.removeAttribute("aria-describedby");
  }

  function clearFieldError(input) {
    if (!input) return;
    input.setAttribute("aria-invalid", "false");
    linkError(input, false);
  }

  function setFieldError(input) {
    if (!input) return;
    input.setAttribute("aria-invalid", "true");
    linkError(input, true);
  }

  // Smoothly scroll "Join the waitlist" anchor links to the hero form and focus email.
  document.addEventListener("click", (event) => {
    const link = event.target?.closest?.('a[href="#waitlist"]');
    if (!link) return;
    const target = document.getElementById("waitlist");
    if (!target) return;
    event.preventDefault();
    const scrollTarget = target.closest?.(".waitlist-wrap") || target;
    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    scrollTarget.scrollIntoView?.({ behavior: reduced ? "auto" : "smooth", block: "center" });
    const emailInput = target.querySelector('input[type="email"]');
    if (emailInput) {
      try {
        emailInput.focus({ preventScroll: true });
      } catch {
        emailInput.focus();
      }
    }
  });

  function keepFieldVisible() {
    const field = document.activeElement;
    if (!field?.matches("[data-waitlist] input")) return;
    const viewport = window.visualViewport;
    const top = viewport?.offsetTop ?? 0;
    const panel = document.querySelector(".cookie-panel");
    const bottom = Math.min(
      top + (viewport?.height ?? window.innerHeight),
      panel?.getBoundingClientRect().top ?? Infinity,
    );
    const wrap = field.closest(".waitlist-wrap") || field;
    const group = wrap.getBoundingClientRect();
    const target = group.height + 24 <= bottom - top ? wrap : field;
    const bounds = target.getBoundingClientRect();
    if (bounds.bottom > bottom || bounds.top < top) {
      target.scrollIntoView({ block: "nearest", behavior: "instant" });
    }
  }

  (window.visualViewport || window).addEventListener("resize", keepFieldVisible);

  for (const form of document.querySelectorAll("[data-waitlist]")) {
    const emailInput = form.querySelector('input[type="email"]');
    const urlInput = form.querySelector('input[name="website"]');
    const submitBtn = form.querySelector('button[type="submit"]');
    const wrap = form.closest?.(".waitlist-wrap") || form.parentElement;
    const msg = wrap?.querySelector("[data-waitlist-msg]");
    if (!emailInput || !submitBtn) continue;

    const defaultBtnLabel = submitBtn.textContent.trim();
    let submitting = false;

    clearFieldError(emailInput);
    clearFieldError(urlInput);

    function syncExpanded(leavingTo) {
      if (!urlInput) return;
      const focusInside = leavingTo !== undefined
        ? Boolean(leavingTo && form.contains(leavingTo))
        : form.contains(document.activeElement);
      const open =
        submitting ||
        focusInside ||
        emailInput.value.trim().length > 0 ||
        urlInput.value.trim().length > 0;
      form.classList.toggle("is-expanded", open);
    }

    function setMsg(text, kind) {
      if (!msg) return;
      msg.textContent = text;
      msg.classList.remove("is-ok", "is-err");
      if (kind) msg.classList.add(kind);
    }

    function setLoading(loading) {
      submitting = loading;
      submitBtn.disabled = loading;
      if (loading) {
        submitBtn.dataset.loading = "true";
        submitBtn.textContent = "Joining...";
        form.setAttribute("aria-busy", "true");
      } else {
        delete submitBtn.dataset.loading;
        submitBtn.textContent = submitBtn.dataset.defaultLabel || defaultBtnLabel;
        form.removeAttribute("aria-busy");
      }
    }

    function syncFieldMessage() {
      if (emailInput.getAttribute("aria-invalid") === "true") {
        setMsg("Please enter a valid email.", "is-err");
      } else if (urlInput?.getAttribute("aria-invalid") === "true") {
        setMsg("Please enter a valid website, or leave it blank.", "is-err");
      } else if (msg?.classList.contains("is-err")) {
        setMsg("", null);
      }
    }

    function validateField(input, valid) {
      if (valid) clearFieldError(input);
      else setFieldError(input);
    }

    function watchField(input, isValid) {
      input.addEventListener("input", () => {
        clearFieldError(input);
        syncFieldMessage();
        syncExpanded();
      });
      input.addEventListener("blur", () => {
        const value = input.value.trim();
        if (value && !isValid(value)) {
          setFieldError(input);
          syncFieldMessage();
        }
      });
    }

    watchField(emailInput, isValidEmail);
    if (urlInput) watchField(urlInput, isValidWebsite);

    form.addEventListener("focusin", () => {
      syncExpanded();
      keepFieldVisible();
    });
    form.addEventListener("focusout", (event) => syncExpanded(event.relatedTarget));

    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (submitting) return;

      const email = emailInput.value.trim();
      const website = urlInput ? urlInput.value.trim() : "";
      const emailValid = isValidEmail(email);
      const websiteValid = isValidWebsite(website);
      validateField(emailInput, emailValid);
      if (urlInput) validateField(urlInput, websiteValid);
      if (!emailValid || !websiteValid) {
        syncFieldMessage();
        syncExpanded();
        (emailValid ? urlInput : emailInput).focus();
        return;
      }

      const endpoint = form.getAttribute("data-endpoint") || form.getAttribute("action") || "/api/waitlist";
      setLoading(true);
      setMsg("Adding you to the waitlist...", null);

      try {
        const referredBy = captureReferralCode();
        const payload = referredBy ? { email, website, referredBy } : { email, website };
        const res = await fetch(endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify(payload),
        });
        let data = null;
        try {
          data = await res.json();
        } catch {}

        if (res.ok) {
          form.reset();
          clearFieldError(emailInput);
          clearFieldError(urlInput);
          setLoading(false);
          syncExpanded(null);
          setMsg("You're on the list. We'll email you when your spot opens.", "is-ok");
          document.dispatchEvent(new CustomEvent("waitlist:joined"));
          if (typeof window.gtag === "function") {
            window.gtag("event", "sign_up", { method: "waitlist" });
          }
          if (data && typeof data.referralCode === "string" && data.referralCode) {
            try {
              window.sessionStorage?.setItem(STATE_STORAGE_KEY, JSON.stringify(data));
            } catch {}
            if (window.location && typeof window.location.assign === "function") {
              window.location.assign(
                `/waitlist/?code=${encodeURIComponent(data.referralCode)}`,
              );
            }
          }
          return;
        }

        const errorMessage = data?.error || "Could not save your signup. Please try again.";
        setLoading(false);
        setMsg(errorMessage, "is-err");
        if (res.status === 400 && urlInput && /website/i.test(errorMessage)) {
          setFieldError(urlInput);
          urlInput.focus();
        } else if (res.status === 400 && /email/i.test(errorMessage)) {
          setFieldError(emailInput);
          emailInput.focus();
        }
      } catch {
        setLoading(false);
        setMsg("Could not save your signup. Please try again.", "is-err");
      }
    });
  }
})();
