export function createFeeds({ feeds, modal, find, tabs, smooth, reducedMotion }) {
  const marks = {
    foldaway: '<path d="M4 4h17l-3 4H9v3h8l-3 4H9v5H4z" fill="currentColor" stroke="none"/>',
    nudgebox: '<rect x="3" y="5" width="18" height="14" rx="3"/><path d="m4 7 8 6 8-6"/>',
    sidepath: '<path d="M5 18 13 6h6L11 18h8" stroke-width="3.2"/>',
    light: '<circle cx="12" cy="12" r="8.5"/><path d="M12 4v16a8 8 0 0 0 0-16" fill="currentColor"/>',
    studio:
      '<path d="M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM16.5 13a3.5 3.5 0 1 1-.01 0" fill="currentColor" stroke="none"/>',
  };
  const glyphs = {
    heart: '<path d="M12 21C9 18 2 14 2 8a5.5 5.5 0 0 1 10-3 5.5 5.5 0 0 1 10 3c0 6-7 10-10 13Z"/>',
    comment: '<path d="M20.1 16.6a9.5 9.5 0 1 0-4.8 4.1l6.2 1.1z" />',
    send: '<path d="M2 8.7 22 2l-6.5 20-4.7-9.1L2 8.7Zm8.8 4.2L22 2"/>',
    bookmark: '<path d="M5 3h14v18l-7-5-7 5Z"/>',
    repost: '<path d="m2 8 3-3 3 3M5 5v10q0 3 3 3h5m9-2-3 3-3-3m3 3V9q0-3-3-3h-5"/>',
    like: '<path d="M7 10 12 3q2-2 3 1v5h5q2 0 1 4l-2 6q0 1-2 1H7Zm0 0H3v10h4Z"/>',
    share: '<path d="M12 16V3M7 8l5-5 5 5M4 14v7h16v-7"/>',
    dots: '<g fill="currentColor" stroke="none"><circle cx="4.5" cy="12" r="1.7"/><circle cx="12" cy="12" r="1.7"/><circle cx="19.5" cy="12" r="1.7"/></g>',
    bubble:
      '<path d="M21.8 10.4c0 5.6-5.2 8.9-13.6 11.7l1-4.1C5 17.6 2 14.8 2 10.6 2 5.8 6.6 2.4 12.3 2.4s9.5 3.1 9.5 8Z"/>',
    reply:
      '<path d="M12 3C6.2 3 2.4 6.4 2.4 11.4c0 3.4 2 5.6 5.9 7l-.6 3.1c7.3-1.3 13.8-5.2 13.8-10.1C21.5 6.1 17.8 3 12 3Z"/>',
    globe: '<circle cx="12" cy="12" r="9"/><ellipse cx="12" cy="12" rx="4" ry="9"/><path d="M3 12h18"/>',
  };
  const icon = (body) => '<svg viewBox="0 0 24 24" aria-hidden="true">' + body + "</svg>";
  const actions = {
    facebook: ["like", "bubble", "share"],
    x: ["reply", "repost", "heart", "bookmark", "share"],
    instagram: ["heart", "comment", "repost", "send", "bookmark"],
    linkedin: ["like", "bubble", "repost", "send"],
  };
  const actionLabels = {
    heart: "Like",
    like: "Like",
    comment: "Comment",
    bubble: "Comment",
    reply: "Reply",
    repost: "Repost",
    send: "Copy caption",
    share: "Copy post",
    bookmark: "Save",
  };
  const ages = ["2h", "2d", "5d", "7d", "10d", "12d", "15d", "17d", "20d", "22d", "25d", "28d"];
  const notice = find("#notice");
  let noticeTimer;

  function announce(message) {
    notice.textContent = message;
    clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => (notice.textContent = ""), 1800);
  }

  function actionButton(key, channel) {
    const label = actionLabels[key];
    const text =
      channel === "facebook"
        ? key === "share"
          ? "Share"
          : label
        : channel === "linkedin"
          ? key === "send"
            ? "Send"
            : label
          : "";
    const toggle = ["like", "heart", "repost", "bookmark"].includes(key);
    const state = toggle
      ? ' aria-pressed="false"'
      : ["comment", "bubble", "reply"].includes(key)
        ? ' aria-expanded="false"'
        : "";
    return (
      '<button data-action="' +
      key +
      '" aria-label="' +
      label +
      '" title="' +
      label +
      '"' +
      state +
      ">" +
      icon(glyphs[key]) +
      (text ? "<span>" + text + "</span>" : "") +
      "</button>"
    );
  }

  function post(item, channel, index) {
    const article = document.createElement("article");
    const when = ages[index];
    const name = "<b>" + item.brand + "</b>";
    const header = {
      facebook: name + "<small>" + when + " · " + icon(glyphs.globe) + "</small>",
      instagram: "<b>" + item.handle + "</b><span> · " + when + "</span>",
      x: name + " <span>@" + item.handle + " · " + when + "</span>",
      linkedin:
        name +
        "<small>" +
        item.category +
        "</small><small>" +
        when +
        " · " +
        icon(glyphs.globe) +
        "</small>",
    };
    const identity =
      '<div class="identity"><div class="avatar" aria-hidden="true">' +
      icon(marks[item.id]) +
      '</div><div class="author">' +
      header[channel] +
      "</div>" +
      '<details><summary aria-label="Post options" title="Post options">' +
      icon(glyphs.dots) +
      "</summary>" +
      '<div class="options"><button data-action="share">Copy caption</button><button data-action="save">Save post</button></div></details></div>';
    const buttons =
      '<div class="actions">' +
      actions[channel].map((key) => actionButton(key, channel)).join("") +
      "</div>";
    const caption =
      '<p class="caption">' +
      (channel === "instagram" ? "<b>" + item.handle + "</b> " : "") +
      "<span></span></p>";
    const media = picture(index);
    article.innerHTML =
      identity + (channel === "instagram" ? media + buttons + caption : caption + media + buttons);
    article.querySelector(".caption span").textContent = item[channel][index];
    article.querySelector(".picture").setAttribute("aria-label", item.alt[index]);
    article.setAttribute("aria-label", item.brand + ", " + when + " ago");
    return article;
  }

  function comment(article, button) {
    let form = article.querySelector("form");
    if (!form) {
      form = document.createElement("form");
      form.className = "comment-box";
      form.innerHTML =
        '<input aria-label="Comment in this preview" maxlength="280" placeholder="Add a comment in this preview…" required><button>Post</button>';
      form.onsubmit = (event) => {
        event.preventDefault();
        const input = form.querySelector("input");
        if (!input.value.trim()) return;
        const reply = document.createElement("p");
        reply.className = "response";
        const user = document.createElement("b");
        user.textContent = "You ";
        reply.append(user, input.value.trim());
        form.before(reply);
        form.reset();
        form.hidden = true;
        button.setAttribute("aria-expanded", "false");
        reply.scrollIntoView({ block: "nearest" });
      };
      form.hidden = true;
      article.append(form);
    }
    form.hidden = !form.hidden;
    button.setAttribute("aria-expanded", !form.hidden);
    if (!form.hidden) form.querySelector("input").focus();
  }

  feeds.addEventListener("click", async (event) => {
    const button = event.target.closest("[data-action]");
    if (!button) return;
    const article = button.closest("article");
    const key = button.dataset.action;
    if (key === "share" || key === "send") {
      const caption = article.querySelector(".caption span");
      try {
        await navigator.clipboard.writeText(caption.textContent);
        announce("Caption copied");
      } catch {
        getSelection().selectAllChildren(caption);
        announce("Caption selected for copying");
      }
    } else if (button.hasAttribute("aria-expanded")) {
      comment(article, button);
    } else {
      const action = key === "save" ? "bookmark" : key;
      const on = article.classList.toggle("is-" + action);
      article.querySelector('[data-action="' + action + '"]')?.setAttribute("aria-pressed", on);
      if (action === "bookmark") {
        article.querySelector("[data-action=save]").textContent = on ? "Unsave post" : "Save post";
        announce(on ? "Saved in this preview" : "Removed from saved posts");
      }
      if (action === "repost") announce(on ? "Reposted in this preview" : "Repost undone");
    }
  });
  modal.addEventListener("click", (event) => {
    for (const details of feeds.querySelectorAll(".identity details[open]")) {
      if (!details.querySelector("summary").contains(event.target)) details.open = false;
    }
  });
  modal.addEventListener("cancel", (event) => {
    const menu = feeds.querySelector(".identity details[open]");
    if (menu) {
      event.preventDefault();
      menu.open = false;
      menu.querySelector("summary").focus({ preventScroll: true });
    }
  });

  function picture(n) {
    return '<div class="picture sheet' + Math.floor(n / 4) + " tile" + (n % 4) + '" role="img"></div>';
  }

  const escapeText = (text) =>
    text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  function panelHeading(key, title, caption) {
    const symbol = tabs.find((t) => t.dataset.feed === key).querySelector("svg").outerHTML;
    return (
      '<div class="section-line"><h2>' +
      symbol +
      title +
      '</h2><small>Preview</small></div><p class="detail">' +
      caption +
      "</p>"
    );
  }
  function site(item, path) {
    return (
      '<div class="site"><div class="avatar">' +
      icon(marks[item.id]) +
      "</div><div><b>" +
      item.brand +
      "</b><span>" +
      item.handle +
      ".example › " +
      path.replaceAll("/", " › ") +
      "</span></div></div>"
    );
  }
  function queryBar(text) {
    return (
      '<div class="query">' +
      icon('<circle cx="10" cy="10" r="7"/><path d="m15 15 6 6"/>') +
      escapeText(text) +
      "</div>"
    );
  }
  function searchPanel(item) {
    const panel = document.createElement("section");
    panel.className = "panel search";
    panel.innerHTML =
      panelHeading("google", "Google Ads", "Two search ads for different customer questions.") +
      item.search
        .map(
          (entry) =>
            '<div class="result">' +
            queryBar(entry.query) +
            '<b class="sponsored">Sponsored</b>' +
            site(item, entry.path) +
            "<h3>" +
            escapeText(entry.title) +
            "</h3><p>" +
            escapeText(entry.description) +
            "</p></div>",
        )
        .join("");
    return panel;
  }
  function seoPanel(item) {
    const panel = document.createElement("section");
    panel.className = "panel search";
    const page = item.seo;
    panel.innerHTML =
      panelHeading("seo", "Search & answers", "An example result and the answers on the page.") +
      '<div class="result">' +
      queryBar(page.query) +
      site(item, page.path) +
      "<h3>" +
      escapeText(page.title) +
      "</h3><p>" +
      escapeText(page.snippet) +
      "</p></div>" +
      '<div class="direct-answer"><h3>Quick answer</h3><p>' +
      escapeText(page.answer) +
      "</p></div>" +
      '<div class="faq"><h3>People also ask</h3>' +
      page.questions
        .map(
          ({ q, a }) =>
            "<details><summary>" +
            escapeText(q) +
            icon('<path d="m6 9 6 6 6-6"/>') +
            "</summary><p>" +
            escapeText(a) +
            "</p></details>",
        )
        .join("") +
      "</div>";
    return panel;
  }
  function metaPanel(item) {
    const panel = document.createElement("section");
    panel.className = "ad-preview";
    panel.innerHTML = panelHeading("meta", "Meta Ads", "Sponsored posts for the Facebook feed.");
    for (const ad of item.meta) {
      const card = document.createElement("article");
      card.innerHTML =
        '<div class="identity"><div class="avatar">' +
        icon(marks[item.id]) +
        '</div><div class="author"><b>' +
        item.brand +
        "</b><small>Sponsored · " +
        icon(glyphs.globe) +
        '</small></div></div><p class="caption">' +
        escapeText(ad.caption) +
        "</p>" +
        picture(ad.tile) +
        '<div class="destination"><div><small>' +
        item.handle +
        ".example</small><b>" +
        escapeText(ad.headline) +
        "</b></div><span>" +
        ad.cta +
        "</span></div>";
      card.querySelector(".picture").setAttribute("aria-label", item.alt[ad.tile]);
      panel.append(card);
    }
    return panel;
  }

  const playPath = '<path d="M7 4v16l13-8Z" fill="currentColor"/>';
  const pausePath = '<path d="M8 5v14M16 5v14" stroke-width="4"/>';
  const speakerPath = '<path d="M11 4 6 9H3v6h3l5 5z"/>';
  let movieObserver;
  function stopReels() {
    movieObserver?.disconnect();
    for (const video of feeds.querySelectorAll("video")) video.pause();
  }
  function syncReels() {
    if (!modal.open || !feeds.querySelector("video")) return;
    stopReels();
    if (!document.hidden) startReels();
  }
  document.addEventListener("visibilitychange", syncReels);
  reducedMotion.addEventListener("change", syncReels);
  function startReels() {
    movieObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const video = entry.target;
          if (!modal.open || entry.intersectionRatio < 0.56 || !feeds.contains(video)) video.pause();
          else if (!reducedMotion.matches && !video.dataset.stopped) video.play().catch(() => {});
        }
      },
      { root: feeds, threshold: [0, 0.56] },
    );
    for (const video of feeds.querySelectorAll("video")) movieObserver.observe(video);
  }
  function reelPosts(item, channel) {
    const youtube = channel === "youtube";
    return (youtube ? [1, 0] : [0, 1]).map((index, order) => {
      const short = item.shorts[index];
      const reel = document.createElement("article");
      reel.className = "reel";
      reel.setAttribute(
        "aria-label",
        (youtube ? "YouTube Short" : "TikTok") + " " + (order + 1) + " of 2",
      );
      const platform = tabs.find((t) => t.dataset.feed === channel).querySelector("svg").outerHTML;
      reel.innerHTML =
        '<div class="clip">' +
        '<video playsinline loop muted preload="none"></video>' +
        (index === 0 ? '<strong class="hook">' + escapeText(short.headline) + "</strong>" : "") +
        '<button class="playback" aria-label="Play video"><span>' +
        icon(playPath) +
        "</span></button>" +
        '<div class="short-brand">' +
        platform +
        (youtube ? "Shorts" : "TikTok") +
        "<span>" +
        (order + 1) +
        " / 2</span></div>" +
        '<div class="movie-tools">' +
        (!index ? '<button class="audio"></button>' : "") +
        '<button data-action="heart" aria-label="Like" aria-pressed="false">' +
        icon(youtube ? glyphs.like : glyphs.heart) +
        "</button>" +
        '<button class="other-clip" aria-label="' +
        (order ? "Previous" : "Next") +
        ' video">' +
        icon('<path d="m5 9 7 7 7-7"/>') +
        "</button></div>" +
        '<div class="credit"><div class="avatar">' +
        icon(marks[item.id]) +
        "</div>@" +
        item.handle +
        "</div>" +
        '<p class="short-copy">' +
        escapeText(short[channel]) +
        '</p><div class="elapsed"></div></div>';
      const video = reel.querySelector("video");
      const play = reel.querySelector(".playback");
      video.muted = true;
      const base = "/town/" + (index ? "guide-" : "film-") + item.id;
      video.poster = base + ".jpg";
      video.src = base + ".mp4";
      video.setAttribute("aria-label", short[channel]);
      function update() {
        play.classList.toggle("playing", !video.paused);
        play.setAttribute("aria-label", video.paused ? "Play video" : "Pause video");
        play.firstChild.innerHTML = icon(video.paused ? playPath : pausePath);
      }
      video.onplay = video.onpause = update;
      video.ontimeupdate = () => {
        if (video.duration)
          reel.querySelector(".elapsed").style.transform =
            "scaleX(" + video.currentTime / video.duration + ")";
      };
      play.onclick = () => {
        if (video.paused) {
          delete video.dataset.stopped;
          video.play().catch(() => announce("Video unavailable"));
        } else {
          video.dataset.stopped = "true";
          video.pause();
        }
      };
      const audio = reel.querySelector(".audio");
      if (audio) {
        const sound = () => {
          audio.setAttribute("aria-label", video.muted ? "Unmute" : "Mute");
          audio.innerHTML = icon(
            speakerPath +
              (video.muted
                ? '<path d="m16 9 6 6m-6 0 6-6"/>'
                : '<path d="M16 8q4 4 0 8M18 4q8 8 0 16"/>'),
          );
        };
        sound();
        audio.onclick = () => {
          video.muted = !video.muted;
          sound();
        };
      }
      reel.querySelector(".other-clip").onclick = () =>
        feeds.scrollTo({ top: order ? 0 : feeds.scrollHeight, behavior: smooth() });
      return reel;
    });
  }

  return {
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
  };
}
