import { animateStreet } from "./street.js";
import { createReport, feedTypes, videoTypes } from "./report.js";
import { createFeeds } from "./feeds.js";

async function asset(file) {
  const response = await fetch("/town/" + file);
  if (!response.ok) throw new Error("Failed to load " + file);
  return response.text();
}

async function init() {
  if (!("adoptedStyleSheets" in document)) return;
  const host = document.getElementById("founder-town");
  const content = document.getElementById("town-template").content;
  const [styles, street, poses, copy] = await Promise.all(
    ["town.css", "street.svg", "cuso.svg", "campaigns.json"].map(asset),
  );
  const campaigns = JSON.parse(copy);
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(styles);
  content.querySelector(".row").insertAdjacentHTML("afterbegin", street);
  content.querySelector(".walker").innerHTML = poses;
  const strip = content.querySelector(".channel-strip");
  const platforms = content.querySelector(".platforms");
  for (const source of host.querySelectorAll("[data-shortcut]")) {
    const key = source.dataset.shortcut;
    const label = key === "seo" ? "SEO" : source.dataset.platform;
    const feed = document.createElement("button");
    feed.type = "button";
    feed.dataset.feed = key;
    feed.title = label;
    feed.setAttribute("aria-label", label);
    const text = document.createElement("span");
    text.textContent = label;
    feed.append(source.querySelector("svg").cloneNode(true), text);
    const shortcut = document.createElement("button");
    shortcut.type = "button";
    shortcut.dataset.shortcut = key;
    shortcut.dataset.label = label;
    shortcut.setAttribute("aria-label", "Explore " + label + " examples");
    shortcut.setAttribute("aria-haspopup", "dialog");
    shortcut.innerHTML = feed.firstElementChild.outerHTML.replaceAll("ig-h", "street-ig");
    strip.append(shortcut);
    platforms.append(feed);
  }
  const root = host.attachShadow({ mode: "open" });
  root.adoptedStyleSheets = [sheet];
  root.append(content);
  const find = (selector) => root.querySelector(selector);
  host.replaceChildren();
  const scene = find(".scene");
  const viewport = find(".viewport");
  const row = find(".row");
  const modal = find("dialog");
  const mobile = matchMedia("(max-width: 720px)");
  const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
  const smooth = () => (reducedMotion.matches ? "instant" : "smooth");
  let current = 0;
  let entry = null;
  const facades = [
    [0, 19.7, 95],
    [19.7, 20.2, 97],
    [39.9, 20.0, 93],
    [59.9, 20.2, 89],
    [80.1, 19.9, 93],
  ];
  const shops = campaigns.map(({ name }, i) => {
    const button = document.createElement("button");
    const [start, width, height] = facades[i];
    button.className = "shop";
    button.style.setProperty("--x", start + "%");
    button.style.setProperty("--w", width + "%");
    button.style.setProperty("--h", height + "%");
    button.setAttribute("aria-label", "Explore " + name);
    button.setAttribute("aria-haspopup", "dialog");
    row.append(button);
    return button;
  });
  const portrait = find(".shop-portrait");
  const feeds = find(".feeds");
  const tabs = [...modal.querySelectorAll("[data-feed]")];

  const {
    post,
    searchPanel,
    seoPanel,
    metaPanel,
    reelPosts,
    stopReels,
    startReels,
    marks,
    icon,
    notice,
  } = createFeeds({ feeds, modal, find, tabs, smooth, reducedMotion });
  const timelines = new Map();
  const featured = {
    instagram: 0,
    x: 1,
    linkedin: 4,
    facebook: 2,
    tiktok: 0,
    youtube: 3,
    google: 0,
    meta: 4,
    seo: 1,
    analytics: 4,
  };
  const panels = { google: searchPanel, seo: seoPanel, meta: metaPanel };
  function preview(item, key) {
    if (videoTypes.includes(key)) return reelPosts(item, key);
    return [panels[key](item)];
  }
  function showFeed(key) {
    const prior = timelines.get(feeds.dataset.channel);
    if (prior) prior.top = feeds.scrollTop;
    stopReels();
    for (const menu of feeds.querySelectorAll(".identity details[open]")) menu.open = false;
    const item = campaigns[current];
    const tab = tabs.find((b) => b.dataset.feed === key);
    tabs.forEach((b) => b.setAttribute("aria-pressed", b === tab));
    feeds.dataset.channel = key;
    feeds.setAttribute("aria-label", tab.getAttribute("aria-label") + " for " + item.brand);
    if (!timelines.has(key)) {
      const posts = feedTypes.includes(key)
        ? item[key].map((_, i) => post(item, key, i))
        : preview(item, key);
      timelines.set(key, { posts, top: 0 });
    }
    const stream = timelines.get(key);
    if (feeds.contains(root.activeElement)) feeds.focus({ preventScroll: true });
    feeds.replaceChildren(...stream.posts);
    feeds.scrollTop = stream.top;
    notice.textContent = "";
    if (videoTypes.includes(key)) startReels();
  }
  function showCampaign(i, feed) {
    current = (i + campaigns.length) % campaigns.length;
    const item = campaigns[current];
    modal.dataset.brand = item.id;
    for (const [index, suffix] of ["", "-2", "-3"].entries())
      modal.style.setProperty("--art" + index, 'url("/town/' + item.id + suffix + '.webp")');
    portrait.style.backgroundPositionX = (current * 100) / (campaigns.length - 1) + "%";
    find("#title").textContent = item.name;
    find("#goal").textContent = item.goal;
    find("#busy").textContent = item.busy;
    find("#example").textContent = item.example;
    find(".intro").scrollTop = 0;
    find("#brand").textContent = item.brand;
    find("#byline").textContent = "@" + item.handle;
    find(".brandmark").innerHTML = icon(marks[item.id]);
    find(".count").textContent = current + 1 + " / " + campaigns.length;
    timelines.clear();
    panels.analytics = createReport({
      item,
      business: current,
      find,
      modal,
      feeds,
      tabs,
      showFeed,
    });
    if (!modal.open) {
      modal.showModal();
      host.toggleAttribute("data-open", true);
    }
    showFeed(feed || item.feed);
  }
  for (const button of strip.querySelectorAll("button")) {
    button.onclick = () => {
      entry = button;
      const key = button.dataset.shortcut;
      showCampaign(featured[key], key);
    };
  }
  for (const tab of tabs) tab.onclick = () => showFeed(tab.dataset.feed);
  function refreshArrows() {
    find("#left").disabled = viewport.scrollLeft < 2;
    find("#right").disabled = viewport.scrollLeft + viewport.clientWidth >= viewport.scrollWidth - 2;
  }
  function pan(direction) {
    viewport.scrollBy({ left: (direction * row.clientWidth) / 5, behavior: smooth() });
  }
  find("#prev").onclick = () => showCampaign(current - 1);
  find("#next").onclick = () => showCampaign(current + 1);
  find("#close").onclick = () => modal.close();
  modal.addEventListener(
    "wheel",
    (e) => {
      if (e.ctrlKey || feeds.contains(e.target)) return;
      const intro = e.target.closest(".intro");
      if (intro && intro.scrollHeight > intro.clientHeight) return;
      if (e.deltaY) feeds.scrollBy(0, e.deltaY * (e.deltaMode === 1 ? 16 : 1));
    },
    { passive: true },
  );
  modal.onkeydown = (e) => {
    if (e.altKey || e.ctrlKey || e.metaKey || e.target.matches("input,select")) return;
    if (!feeds.contains(e.target)) {
      const panel = feeds;
      const page = panel.clientHeight * 0.86;
      const distance = {
        ArrowDown: 48,
        ArrowUp: -48,
        PageDown: page,
        PageUp: -page,
        Home: -panel.scrollHeight,
        End: panel.scrollHeight,
      }[e.key];
      if (distance !== undefined) {
        e.preventDefault();
        panel.scrollBy(0, distance);
      }
    }
    if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
      e.preventDefault();
      const delta = e.key === "ArrowRight" ? 1 : -1;
      showCampaign(current + delta);
    }
  };
  modal.onclick = (e) => {
    const r = modal.getBoundingClientRect();
    if (
      e.target === modal &&
      (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)
    )
      modal.close();
  };
  modal.onclose = () => {
    stopReels();
    host.removeAttribute("data-open");
    const fromStrip = entry?.closest(".channel-strip");
    const target = fromStrip ? entry : shops[current];
    target.focus({ preventScroll: true });
    const bounds = target.getBoundingClientRect();
    const outer = viewport.getBoundingClientRect();
    const center = bounds.top + bounds.height / 2;
    const offscreen = center < 0 || center > window.innerHeight;
    if (offscreen || (!fromStrip && (bounds.left < outer.left - 2 || bounds.right > outer.right + 2))) {
      target.scrollIntoView({ block: offscreen ? "center" : "nearest", inline: "center", behavior: smooth() });
    }
  };
  find("#left").onclick = () => pan(-1);
  find("#right").onclick = () => pan(1);
  viewport.addEventListener("scroll", refreshArrows, { passive: true });
  new ResizeObserver(refreshArrows).observe(viewport);

  function resize() {
    scene.classList.toggle("phone", mobile.matches);
    refreshArrows();
  }
  mobile.addEventListener("change", resize);
  resize();
  animateStreet({
    reducedMotion,
    scene,
    row,
    viewport,
    modal,
    shops,
    showCampaign,
    selectShop: (i) => {
      entry = shops[i];
    },
  });

  root.addEventListener(
    "click",
    (event) => {
      const track = window.cmoAnalytics?.townClick;
      const button = event.target.closest("button");
      if (!track || !button) return;
      const { shortcut, feed, stat, metric, breakdown, action } = button.dataset;
      const shop = shops.indexOf(button);
      if (shop >= 0) {
        const item = campaigns[shop];
        return track("shop", item.id, item.feed);
      }
      if (shortcut) return track("shortcut", campaigns[featured[shortcut]].id, shortcut);
      if (button.id === "prev" || button.id === "next") {
        const delta = button.id === "prev" ? -1 : 1;
        const item = campaigns[(current + delta + campaigns.length) % campaigns.length];
        return track(button.id, item.id, item.feed);
      }
      const business = campaigns[current].id;
      const channel = feeds.dataset.channel;
      if (feed) track("channel", business, feed);
      else if (stat || metric) track("metric", business, "analytics", stat || metric);
      else if (breakdown)
        track("breakdown", business, breakdown, button.closest(".results").dataset.metric);
      else if (action) track("post_" + action, business, channel);
      else if (button.id === "close") track("close", business, channel);
      else if (button.matches(".playback,.audio,.other-clip")) track("video_control", business, channel);
    },
    true,
  );
}

init().catch((error) => console.error("Could not load the campaign examples", error));
