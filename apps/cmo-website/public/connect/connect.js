(() => {
  const tabs = [...document.querySelectorAll('[role="tab"]')];
  const panels = [...document.querySelectorAll('[role="tabpanel"]')];
  const statusEl = document.querySelector("[data-copy-status]");

  function panelFor(tab) {
    const id = tab.dataset.panel || tab.getAttribute("aria-controls");
    return id ? panels.find((panel) => panel.id === id) : null;
  }

  function activateTab(tab, focusTab = false) {
    const target = panelFor(tab);
    if (!target) return;
    for (const item of tabs) {
      const selected = item === tab;
      item.setAttribute("aria-selected", selected ? "true" : "false");
      item.tabIndex = selected ? 0 : -1;
    }
    for (const panel of panels) {
      if (panel === target) panel.removeAttribute("hidden");
      else panel.setAttribute("hidden", "until-found");
    }
    tab.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    if (focusTab) tab.focus();
  }

  for (const panel of panels) {
    panel.addEventListener("beforematch", () => {
      const tab = tabs.find((item) => item.id === panel.getAttribute("aria-labelledby"));
      if (tab) activateTab(tab);
    });
  }

  for (const tab of tabs) {
    tab.addEventListener("click", () => activateTab(tab));
    tab.addEventListener("keydown", (event) => {
      const index = tabs.indexOf(tab);
      if (index === -1) return;
      let nextIndex = null;
      if (event.key === "ArrowRight") nextIndex = (index + 1) % tabs.length;
      else if (event.key === "ArrowLeft") nextIndex = (index - 1 + tabs.length) % tabs.length;
      else if (event.key === "Home") nextIndex = 0;
      else if (event.key === "End") nextIndex = tabs.length - 1;
      if (nextIndex === null) return;
      event.preventDefault();
      activateTab(tabs[nextIndex], true);
    });
  }

  async function copyText(text) {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch {
        // Fall through to execCommand fallback.
      }
    }
    const helper = document.createElement("textarea");
    helper.value = text;
    helper.setAttribute("readonly", "");
    helper.style.position = "fixed";
    helper.style.opacity = "0";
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

  const resetTimers = new WeakMap();
  let statusTimer = null;
  let announceFrame = null;

  function announceCopy(message) {
    if (!statusEl) return;
    if (statusTimer) clearTimeout(statusTimer);
    if (announceFrame) cancelAnimationFrame(announceFrame);
    statusEl.textContent = "";
    const write = () => {
      announceFrame = null;
      statusEl.textContent = message;
    };
    if (typeof requestAnimationFrame === "function") {
      announceFrame = requestAnimationFrame(write);
    } else {
      write();
    }
    statusTimer = setTimeout(() => {
      statusTimer = null;
      statusEl.textContent = "";
    }, 2000);
  }

  for (const button of document.querySelectorAll("[data-copy], [data-copy-target]")) {
    const defaultLabel = button.dataset.copyLabel || button.textContent.trim();
    button.addEventListener("click", async () => {
      let text = button.dataset.copy || "";
      if (!text && button.dataset.copyTarget) {
        const target = document.getElementById(button.dataset.copyTarget);
        text = target ? target.textContent.trim() : "";
      }
      if (!text) return;
      const ok = await copyText(text);
      if (!ok) return;
      button.textContent = "Copied";
      button.dataset.copied = "true";
      announceCopy(`Copied: ${defaultLabel}`);
      const prevTimer = resetTimers.get(button);
      if (prevTimer) clearTimeout(prevTimer);
      const timer = setTimeout(() => {
        button.textContent = defaultLabel;
        delete button.dataset.copied;
      }, 2000);
      resetTimers.set(button, timer);
    });
  }
})();
