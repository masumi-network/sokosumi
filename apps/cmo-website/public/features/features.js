(() => {
  // Accessible multi-tablist controller with arrow keys, beforematch, and URL hash sync
  const groups = Array.from(document.querySelectorAll("[data-tab-group]"));
  const controllers = [];

  for (const group of groups) {
    const tabs = Array.from(group.querySelectorAll('[role="tab"][data-tab]'));
    const panels = Array.from(
      group.querySelectorAll('[role="tabpanel"][data-tab-panel]'),
    );
    if (!tabs.length || !panels.length) continue;

    function activate(
      tabKey,
      { focusTab = false, scrollTab = true, updateHash = false } = {},
    ) {
      const match = tabs.find((tab) => tab.dataset.tab === tabKey) || tabs[0];
      const activeKey = match.dataset.tab;
      let activePanelId = "";

      for (const tab of tabs) {
        const isSelected = tab.dataset.tab === activeKey;
        tab.setAttribute("aria-selected", isSelected ? "true" : "false");
        tab.setAttribute("tabindex", isSelected ? "0" : "-1");
        if (isSelected && focusTab && typeof tab.focus === "function") {
          tab.focus();
        }
        if (
          isSelected &&
          scrollTab &&
          typeof tab.scrollIntoView === "function"
        ) {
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
        const isSelected = panel.dataset.tabPanel === activeKey;
        if (isSelected) {
          activePanelId = panel.id || "";
          panel.removeAttribute("hidden");
          panel.hidden = false;
        } else {
          panel.hidden = "until-found";
          panel.setAttribute("hidden", "until-found");
        }
      }

      if (
        updateHash &&
        activePanelId &&
        typeof history !== "undefined" &&
        typeof history.replaceState === "function"
      ) {
        try {
          history.replaceState(null, "", `#${activePanelId}`);
        } catch {
          // Ignore restricted history contexts (e.g. opaque origins)
        }
      }
    }

    for (const tab of tabs) {
      tab.addEventListener("click", () => {
        activate(tab.dataset.tab, {
          focusTab: false,
          scrollTab: true,
          updateHash: true,
        });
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
        activate(tabs[nextIdx].dataset.tab, {
          focusTab: true,
          scrollTab: true,
          updateHash: true,
        });
      });
    }

    // Sync active tab when browser Find-in-page reveals a hidden="until-found" panel
    for (const panel of panels) {
      panel.addEventListener("beforematch", () => {
        activate(panel.dataset.tabPanel, {
          focusTab: false,
          scrollTab: true,
          updateHash: false,
        });
      });
    }

    const initialTab =
      tabs.find((t) => t.getAttribute("aria-selected") === "true") || tabs[0];
    activate(initialTab.dataset.tab, {
      focusTab: false,
      scrollTab: false,
      updateHash: false,
    });

    controllers.push({ tabs, panels, activate });
  }

  // Open collapsible full channel reference when navigating to #channel-reference
  const channelDetails = document.getElementById("channel-reference-details");
  const openChannelTriggers = Array.from(
    document.querySelectorAll("[data-open-channel-ref]"),
  );
  for (const trigger of openChannelTriggers) {
    trigger.addEventListener("click", () => {
      if (channelDetails) channelDetails.open = true;
    });
  }

  // Deep-link URL hash support for both tab groups and channel reference
  function syncFromHash() {
    if (typeof location === "undefined" || !location.hash) return;
    const raw = location.hash.slice(1).toLowerCase();
    if (!raw) return;

    if (
      channelDetails &&
      (raw === "channel-reference" || raw === "channel-reference-details")
    ) {
      channelDetails.open = true;
      return;
    }

    for (const ctrl of controllers) {
      const matchPanel = ctrl.panels.find(
        (panel) =>
          (panel.id && panel.id.toLowerCase() === raw) ||
          (panel.dataset.tabPanel &&
            panel.dataset.tabPanel.toLowerCase() === raw),
      );
      if (matchPanel) {
        ctrl.activate(matchPanel.dataset.tabPanel, {
          focusTab: false,
          scrollTab: true,
          updateHash: false,
        });
        return;
      }
    }
  }

  syncFromHash();
  if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    window.addEventListener("hashchange", syncFromHash);
  }
})();
