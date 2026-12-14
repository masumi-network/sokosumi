export const feedTypes = ["instagram", "x", "linkedin", "facebook"];
export const videoTypes = ["tiktok", "youtube"];

const metrics = { views: "Views", engagements: "Engagements" };
const sum = (values) => values.reduce((a, b) => a + b, 0);
const number = (n) => n.toLocaleString("en-US");
const compact = (n) => (n >= 10000 ? (n / 1000).toFixed(1) + "K" : number(n));
const volumeByPlan = {
  starter: [41, 23],
  growth: [63, 34],
  scale: [102, 60],
};
const monthlyExamples = {
  foldaway: { plan: "growth", mix: [824, 83, 27, 369, 1123, 396], rate: 0.036 },
  nudgebox: { plan: "starter", mix: [29, 168, 187, 15, 22, 33], rate: 0.057 },
  sidepath: { plan: "starter", mix: [253, 219, 43, 96, 415, 154], rate: 0.049 },
  light: { plan: "growth", mix: [689, 41, 98, 254, 276, 537], rate: 0.071 },
  studio: { plan: "scale", mix: [1089, 527, 1827, 343, 314, 439], rate: 0.047 },
};
export function sampleResults(item, business) {
  const channels = [...feedTypes, ...videoTypes];
  const { plan, mix, rate } = monthlyExamples[item.id];
  const [perFeed, perVideoChannel] = volumeByPlan[plan];
  const posts = feedTypes.length * perFeed + videoTypes.length * perVideoChannel;
  const breakdown = channels.map((key, i) => {
    const daily = Array.from({ length: 30 }, (_, d) => {
      const wave =
        d >= 27
          ? [-0.05, 0.18, 0.4][d - 27]
          : Math.sin((d + 1) * (business + 1) * 1.44) * 0.13 +
            Math.cos(d * 2.5 + i) * 0.26 +
            Math.sin(d * 0.56 + i / 4) * 0.16;
      const views = Math.round((0.9 + d * 0.36) * (1 + wave) * mix[i]);
      const dailyRate =
        d >= 27
          ? [1.09, 1.2, 1.32][d - 27]
          : 0.62 + d * 0.018 + 0.19 * Math.cos(d * 1.18 + business + i / 6);
      const engagements = Math.round(views * rate * dailyRate);
      return { views, engagements };
    });
    return {
      key,
      daily,
      views: sum(daily.map((p) => p.views)),
      engagements: sum(daily.map((p) => p.engagements)),
    };
  });
  const result = { posts, perFeed, perVideoChannel, breakdown };
  for (const key in metrics) {
    const days = Array.from({ length: 30 }, (_, i) => sum(breakdown.map((row) => row.daily[i][key])));
    result[key] = { days, total: sum(days) };
  }
  return result;
}

export function createReport({ item, business, find, modal, feeds, tabs, showFeed }) {
  const stats = sampleResults(item, business);
  function trend(key, wide = false) {
    const { days } = stats[key];
    const w = wide ? 354 : 130,
      h = wide ? 135 : 42;
    const end = h + 3;
    const max =
      Math.ceil(Math.max(...days) / (key === "views" ? 250 : 10)) * (key === "views" ? 250 : 10);
    const xs = days.map((d, i) => 3 + (i * (w - 6)) / 29);
    const ys = days.map((d) => end - (h * d) / max);
    const path = days
      .map((d, i) => (i ? "L" : "M") + xs[i].toFixed(1) + " " + ys[i].toFixed(1))
      .join(" ");
    const id = (wide ? "full-" : "mini-") + key;
    const grid = wide
      ? [0, 0.5, 1]
          .map(
            (p) =>
              '<line x1="3" x2="351" y1="' +
              (end - h * p) +
              '" y2="' +
              (end - h * p) +
              '" stroke="#e4e3e6" stroke-dasharray="3 4"/>',
          )
          .join("")
      : "";
    return (
      '<svg aria-hidden="true" viewBox="0 0 ' +
      w +
      " " +
      (end + 2) +
      '" preserveAspectRatio="none">' +
      '<defs><linearGradient id="' +
      id +
      '" x1="0" x2="0" y1="0" y2="1"><stop stop-color="currentColor" stop-opacity=".23"/><stop offset="1" stop-color="currentColor" stop-opacity=".015"/></linearGradient></defs>' +
      grid +
      '<path d="' +
      path +
      "V" +
      end +
      'H3Z" stroke="none" fill="url(#' +
      id +
      ')"/>' +
      '<path d="' +
      path +
      '" stroke-width="' +
      (wide ? 2.7 : 1.85) +
      '"/>' +
      '<circle cx="' +
      xs[29] +
      '" cy="' +
      ys[29] +
      '" r="2.5" fill="currentColor" stroke="none"/>' +
      (wide
        ? '<g class="probe"><path stroke-width="1" stroke-dasharray="3 3" d="M0 2v136"/><circle fill="currentColor" stroke="white" stroke-width="2" r="5"/></g>'
        : "") +
      "</svg>"
    );
  }

  function showTotals() {
    find("#volume").textContent = stats.posts + " posts";
    find("#volume").title =
      stats.perFeed +
      " posts each on Instagram, X, LinkedIn and Facebook, plus " +
      stats.perVideoChannel +
      " each on TikTok and YouTube";
    for (const button of modal.querySelectorAll(".totals button")) {
      const key = button.dataset.stat;
      button.innerHTML =
        "<span>" + metrics[key] + "</span><b>" + compact(stats[key].total) + "</b>" + trend(key);
      button.setAttribute(
        "aria-label",
        metrics[key] + ", " + number(stats[key].total) + " in 30 days. Open illustrative chart",
      );
      button.onclick = () => {
        showFeed("analytics");
        feeds.scrollTop = 0;
        selectMetric(key);
      };
    }
  }

  let selectMetric;
  function resultsPanel() {
    const panel = document.createElement("section");
    panel.className = "results panel";
    panel.innerHTML =
      '<div class="section-line"><h2>Analytics</h2><small>Illustrative data</small></div>' +
      '<p class="detail">' +
      stats.posts +
      " posts across six channels in 30 days</p>" +
      '<div class="metric-tabs">' +
      Object.keys(metrics)
        .map(
          (key) =>
            '<button data-metric="' +
            key +
            '"><span>' +
            metrics[key] +
            "</span><b>" +
            number(stats[key].total) +
            "</b></button>",
        )
        .join("") +
      "</div>" +
      '<div class="plot"><div class="readout"></div><div class="graph"></div><div class="dates"><span>Day 1</span><span>Day 15</span><span>Day 30</span></div></div>' +
      '<p class="definition"></p><h3>By channel</h3><div class="breakdown"></div>' +
      '<p class="disclaimer">These numbers illustrate a fictional campaign. Actual results will vary.</p>';
    const graph = panel.querySelector(".graph");
    function chooseMetric(key) {
      panel.dataset.metric = key;
      for (const button of panel.querySelectorAll("[data-metric]"))
        button.setAttribute("aria-pressed", key === button.dataset.metric);
      const { days } = stats[key];
      graph.innerHTML =
        trend(key, true) +
        '<input type="range" min="1" max="30" value="30" aria-label="Day of campaign">';
      const slider = graph.querySelector("input");
      const probe = graph.querySelector(".probe");
      const points = graph.querySelectorAll("svg > path")[1].getAttribute("d").slice(1).split("L");
      function inspect(day) {
        const value = "Day " + day + " · " + number(days[day - 1]) + " " + key;
        panel.querySelector(".readout").textContent = value;
        slider.setAttribute("aria-valuetext", value);
        slider.value = day;
        const [x, y] = points[day - 1].split(" ");
        probe.setAttribute("transform", "translate(" + x + " 0)");
        probe.querySelector("circle").setAttribute("cy", y);
      }
      slider.oninput = () => inspect(Number(slider.value));
      slider.onpointermove = (e) => {
        if (e.pointerType === "mouse")
          inspect(1 + Math.round(29 * Math.min(1, Math.max(0, e.offsetX / slider.clientWidth))));
      };
      inspect(30);
      panel.querySelector(".definition").textContent =
        key === "views"
          ? "Daily views count how often people saw a post or played a short."
          : "Daily engagements include likes, comments, shares and saves.";
      const sorted = [...stats.breakdown].sort((a, b) => b[key] - a[key]);
      panel.querySelector(".breakdown").replaceChildren(
        ...sorted.map((row) => {
          const button = document.createElement("button");
          const channel = tabs.find((t) => t.dataset.feed === row.key);
          button.innerHTML =
            "<span>" +
            channel.innerHTML.replaceAll("ig-h", "report-ig") +
            '</span><i><i style="width:' +
            (row[key] / sorted[0][key]) * 100 +
            '%"></i></i><b>' +
            number(row[key]) +
            "</b>";
          button.dataset.breakdown = row.key;
          button.onclick = () => showFeed(row.key);
          return button;
        }),
      );
    }
    for (const button of panel.querySelectorAll("[data-metric]"))
      button.onclick = () => chooseMetric(button.dataset.metric);
    selectMetric = chooseMetric;
    chooseMetric("views");
    return panel;
  }

  showTotals();
  return resultsPanel;
}
