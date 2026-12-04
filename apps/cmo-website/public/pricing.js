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
      const strikeEl = card.querySelector("[data-plan-strike]");
      const unitEl = card.querySelector("[data-plan-unit]");
      const noteEl = card.querySelector("[data-plan-note]");
      if (!priceEl || !unitEl || !noteEl) return;

      const monthly = card.dataset.monthlyPrice || "";
      const yearlyEquiv = card.dataset.yearlyEquiv || "";
      const yearlyTotal = card.dataset.yearlyTotal || "";
      const yearlySave = card.dataset.yearlySave || "";

      unitEl.textContent = "/mo";

      if (isYearly) {
        priceEl.textContent = yearlyEquiv;
        if (strikeEl) {
          strikeEl.textContent = monthly;
          strikeEl.hidden = false;
        }
        noteEl.textContent = "";
        const strong = document.createElement("strong");
        strong.textContent = `Billed ${yearlyTotal}/yr`;
        noteEl.append(strong, ` · Save ${yearlySave}`);
      } else {
        priceEl.textContent = monthly;
        if (strikeEl) {
          strikeEl.textContent = "";
          strikeEl.hidden = true;
        }
        noteEl.textContent = `Billed monthly · Save ${yearlySave}/yr on yearly`;
      }
    });
  }

  const params = new URLSearchParams(window.location.search);
  const initial = params.get("billing") === "monthly" ? "monthly" : "yearly";
  applyBilling(initial);

  buttons.forEach((btn) => {
    btn.addEventListener("click", () => {
      const cycle = btn.dataset.billingBtn === "monthly" ? "monthly" : "yearly";
      applyBilling(cycle);
    });
  });
})();
