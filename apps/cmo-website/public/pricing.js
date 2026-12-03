(() => {
  const buttons = Array.from(document.querySelectorAll("[data-billing-btn]"));
  const cards = Array.from(document.querySelectorAll("[data-plan-card]"));
  if (!buttons.length || !cards.length) return;

  function applyBilling(cycle) {
    const isYearly = cycle === "yearly";
    buttons.forEach((btn) => {
      const active = btn.dataset.billingBtn === cycle;
      btn.setAttribute("aria-pressed", active ? "true" : "false");
    });

    cards.forEach((card) => {
      const priceEl = card.querySelector("[data-plan-price]");
      const unitEl = card.querySelector("[data-plan-unit]");
      const noteEl = card.querySelector("[data-plan-note]");
      if (!priceEl || !unitEl || !noteEl) return;

      if (isYearly) {
        priceEl.textContent = card.dataset.yearlyTotal || "";
        unitEl.textContent = "/yr";
        const equiv = card.dataset.yearlyEquiv || "";
        const save = card.dataset.yearlySave || "";
        noteEl.textContent = "";
        const strong = document.createElement("strong");
        strong.textContent = `${equiv}/mo`;
        noteEl.append(strong, ` · Save ${save}/yr (2 months free)`);
      } else {
        priceEl.textContent = card.dataset.monthlyPrice || "";
        unitEl.textContent = "/mo";
        noteEl.textContent = `${card.dataset.yearlyTotal || ""}/yr if billed yearly`;
      }
    });
  }

  const params = new URLSearchParams(window.location.search);
  const initial = params.get("billing") === "yearly" ? "yearly" : "monthly";
  applyBilling(initial);

  buttons.forEach((btn) => {
    btn.addEventListener("click", () => {
      const cycle = btn.dataset.billingBtn === "yearly" ? "yearly" : "monthly";
      applyBilling(cycle);
    });
  });
})();
