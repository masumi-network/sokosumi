(() => {
  // ---- 1. User-flow phase tabs (progressive enhancement with beforematch + arrow keys) ----
  const tablist = document.querySelector("[data-flow-tablist]");
  const tabs = Array.from(document.querySelectorAll("[data-flow-tab]"));
  const panels = Array.from(document.querySelectorAll("[data-flow-panel]"));

  function activateFlow(flowId, { focusTab = false, scrollTab = true } = {}) {
    if (!tabs.length || !panels.length) return;
    const match = tabs.find((tab) => tab.dataset.flowTab === flowId) || tabs[0];
    const activeId = match.dataset.flowTab;

    for (const tab of tabs) {
      const isSelected = tab.dataset.flowTab === activeId;
      tab.setAttribute("aria-selected", isSelected ? "true" : "false");
      tab.setAttribute("tabindex", isSelected ? "0" : "-1");
      if (isSelected && focusTab && typeof tab.focus === "function") {
        tab.focus();
      }
      if (isSelected && scrollTab && typeof tab.scrollIntoView === "function") {
        try {
          tab.scrollIntoView({
            block: "nearest",
            inline: "nearest",
            container: "nearest",
          });
        } catch {
          tab.scrollIntoView({ block: "nearest", inline: "nearest" });
        }
      }
    }

    for (const panel of panels) {
      const isSelected = panel.dataset.flowPanel === activeId;
      if (isSelected) {
        panel.removeAttribute("hidden");
        panel.hidden = false;
      } else {
        panel.hidden = "until-found";
        panel.setAttribute("hidden", "until-found");
      }
    }
  }

  if (tabs.length && panels.length) {
    for (const tab of tabs) {
      tab.addEventListener("click", () => {
        activateFlow(tab.dataset.flowTab, { focusTab: false, scrollTab: true });
      });

      tab.addEventListener("keydown", (event) => {
        const idx = tabs.indexOf(tab);
        if (idx === -1) return;
        let nextIdx = null;
        if (event.key === "ArrowRight") nextIdx = (idx + 1) % tabs.length;
        else if (event.key === "ArrowLeft")
          nextIdx = (idx - 1 + tabs.length) % tabs.length;
        else if (event.key === "Home") nextIdx = 0;
        else if (event.key === "End") nextIdx = tabs.length - 1;
        if (nextIdx === null) return;
        event.preventDefault();
        activateFlow(tabs[nextIdx].dataset.flowTab, {
          focusTab: true,
          scrollTab: true,
        });
      });
    }

    // Sync tab selection when browser Find-in-page reveals a hidden="until-found" panel
    for (const panel of panels) {
      panel.addEventListener("beforematch", () => {
        activateFlow(panel.dataset.flowPanel, {
          focusTab: false,
          scrollTab: true,
        });
      });
    }

    const initialTab =
      tabs.find((t) => t.getAttribute("aria-selected") === "true") || tabs[0];
    activateFlow(initialTab.dataset.flowTab, {
      focusTab: false,
      scrollTab: false,
    });
  }

  // ---- 2. Scrollspy jump nav (native scroll-target-group + IntersectionObserver fallback) ----
  const jumpNav = document.querySelector("[data-jump-nav]");
  const jumpLinks = jumpNav
    ? Array.from(jumpNav.querySelectorAll('a[href^="#"]'))
    : [];

  if (jumpNav && jumpLinks.length) {
    const supportsScrollTargetGroup =
      typeof CSS !== "undefined" &&
      typeof CSS.supports === "function" &&
      CSS.supports("scroll-target-group: auto");

    if (supportsScrollTargetGroup) {
      const syncAriaCurrent = () => {
        const current = jumpNav.querySelector("a:target-current");
        for (const link of jumpLinks) {
          link.setAttribute(
            "aria-current",
            link === current ? "true" : "false",
          );
        }
      };
      syncAriaCurrent();
      document.addEventListener("scrollend", syncAriaCurrent);
    } else if (typeof IntersectionObserver !== "undefined") {
      const sections = jumpLinks
        .map((link) => {
          const id = (link.getAttribute("href") || "").slice(1);
          return id ? document.getElementById(id) : null;
        })
        .filter(Boolean);

      const setCurrent = (activeId) => {
        for (const link of jumpLinks) {
          const isActive = link.getAttribute("href") === `#${activeId}`;
          link.classList.toggle("target-current", isActive);
          link.setAttribute("aria-current", isActive ? "true" : "false");
        }
      };

      const observer = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            if (entry.isIntersecting && entry.target.id) {
              setCurrent(entry.target.id);
            }
          }
        },
        { rootMargin: "-25% 0px -65% 0px", threshold: 0 },
      );

      for (const section of sections) {
        observer.observe(section);
      }
      if (sections[0]?.id) setCurrent(sections[0].id);
    }
  }
})();
