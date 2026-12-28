export function animateStreet({
  reducedMotion, scene, row, viewport, modal, shops, campaigns, showCampaign, selectShop,
}) {
  const walker = row.querySelector(".walker");
  const effects = [...row.querySelectorAll(".building")];
  const poses = Object.fromEntries(
    [...walker.querySelectorAll("[data-pose]")].map((el) => [el.dataset.pose, el]),
  );
  const rig = Object.fromEntries(
    [...walker.querySelectorAll("[data-part]")].map((el) => [el.dataset.part, el]),
  );
  for (const leg of walker.querySelectorAll("[data-leg]")) {
    rig[leg.dataset.leg] = {
      tubes: leg.querySelectorAll("[data-tube]"),
      shoe: leg.querySelector("[data-shoe]"),
    };
  }
  const turn = (el, pivot, angle, pre = "") =>
    el.setAttribute("transform", pre + "rotate(" + angle.toFixed(2) + " " + pivot.join(" ") + ")");
  const GROUND = 1344;
  const ANKLE_UP = 138;
  const SHOE = { ankle: [875, 1200], flat: 23 };
  const HIPS = { near: [850, 1060], far: [588, 930] };
  const REST = { near: GROUND - ANKLE_UP - HIPS.near[1], far: GROUND - ANKLE_UP - HIPS.far[1] };
  const REACH = { near: REST.near * 1.22, far: REST.far * 1.1 };
  const ARMS = { armL: [365, 700], armR: [880, 815] };
  const WAVE_PIVOT = [1265, 1190];
  const GAIT = { T: 0.48, stance: 0.58, S: 238, LIFT: 72, ARM: 24, LEAN: 4, BOB: 24 };
  const smoothStep = (t) => t * t * (3 - 2 * t);
  const wrap = (p) => ((p % 1) + 1) % 1;
  function foot(p, k, stride, speed) {
    const reach = GAIT.S * (1 + 0.84 * speed);
    const stance = reach / stride;
    if (p < stance) {
      const s = p / stance;
      const roll =
        s < 0.25 ? -14 * (1 - smoothStep(s / 0.25)) : s > 0.75 ? 26 * smoothStep((s - 0.75) / 0.25) : 0;
      const heel = s > 0.75 ? 34 * ((s - 0.75) / 0.25) ** 1.5 : 0;
      return { dx: (0.5 - s) * reach * k, up: heel * k, angle: roll * k };
    }
    const s = (p - stance) / (1 - stance);
    return {
      dx: (smoothStep(s) - 0.5) * reach * k,
      up: (34 * (1 - s) + GAIT.LIFT * (1 + speed * 0.55) * Math.sin(Math.PI * s)) * k,
      angle: (26 - 40 * smoothStep(s)) * k,
    };
  }

  function drawLeg(n, f, drop) {
    const hx = HIPS[n][0];
    const hy = HIPS[n][1] + drop;
    const ax = hx + f.dx;
    const ay = GROUND - ANKLE_UP - f.up;
    const dist = Math.hypot(ax - hx, ay - hy);

    const bend = Math.sqrt(Math.max(0, REACH[n] ** 2 - dist * dist)) * 0.5;
    const nx = (ay - hy) / dist;
    const ny = -(ax - hx) / dist;
    const d = `M${hx.toFixed(1)} ${hy.toFixed(1)} Q${((hx + ax) / 2 + nx * bend).toFixed(1)} ${((hy + ay) / 2 + ny * bend).toFixed(1)} ${ax.toFixed(1)} ${ay.toFixed(1)}`;
    rig[n].tubes.forEach((t) => t.setAttribute("d", d));
    rig[n].shoe.setAttribute(
      "transform",
      `translate(${(ax - SHOE.ankle[0]).toFixed(1)} ${(ay - SHOE.ankle[1]).toFixed(1)}) rotate(${(SHOE.flat + f.angle).toFixed(2)} ${SHOE.ankle[0]} ${SHOE.ankle[1]})`,
    );
  }
  function walkPose(ph, k, stride = GAIT.S / GAIT.stance, speed = 0) {
    const drop = (GAIT.BOB + speed * 34) * k * (0.5 + 0.5 * Math.cos(4 * Math.PI * (ph - 0.1)));
    drawLeg("far", foot(wrap(ph + 0.5), k, stride, speed), drop);
    drawLeg("near", foot(wrap(ph), k, stride, speed), drop);

    const rock = (GAIT.LEAN + speed * 7) * k + 1.6 * k * Math.sin(4 * Math.PI * wrap(ph - 0.12));
    const upper = `translate(0 ${drop.toFixed(1)}) rotate(${rock.toFixed(2)} ${HIPS.near[0]} ${HIPS.near[1]}) `;
    rig.body.setAttribute("transform", upper);

    const swing = Math.sin(2 * Math.PI * wrap(ph - 0.08)) * (GAIT.ARM + speed * 14) * k;
    turn(rig.armR, ARMS.armR, swing, upper);
    turn(rig.armL, ARMS.armL, swing * 0.8, upper);
  }

  const street = row.querySelector(".streetscape");
  const visitor = street.querySelector(".visitor");
  const heels = [...visitor.querySelectorAll(".heel")];
  const sleeves = [...visitor.querySelectorAll(".sleeve")];
  const back = visitor.querySelector(".back");
  const doors = effects.map((building) => building.querySelector(".entrance"));
  const length = street.viewBox.baseVal.width;
  const panels = doors.map((door) => door.querySelector(".panel"));
  const pivots = [];
  const entrances = doors.map((door) => {
    const b = door.querySelector(".opening").getBBox();
    pivots.push(b.x + (door.classList.contains("reverse") ? b.width : 0));
    return (b.x + b.width / 2) / length;
  });
  const clamp = (n, min = 0, max = 1) => Math.max(min, Math.min(max, n));
  const blend = (from, to, t) => from + (to - from) * t;
  const ease = (t) => smoothStep(clamp(t));
  let x = 0.174,
    direction = 1,
    phase = 0.25,
    target = entrances[1],
    start = x;
  let arrival = null;
  let state = "roaming",
    elapsed = 0,
    duration = 0,
    hover = -1,
    focus = -1,
    visit = -1;
  let width = 0,
    size = 0,
    steps = entrances,
    visible = true,
    frameId = 0,
    last = 0;
  let left = 0,
    right = 1;

  function setState(value) {
    walker.dataset.state = state = value;
    elapsed = 0;
  }
  function pose(name) {
    if (walker.dataset.pose === name) return;
    walker.dataset.pose = name;
    for (const [key, el] of Object.entries(poses))
      el.style.visibility = key === name ? "visible" : "hidden";
  }
  function place(scale = 1, lift = 0) {
    walker.style.transform =
      "translate3d(" +
      (width * x - size / 2).toFixed(2) +
      "px," +
      (-size * lift).toFixed(2) +
      "px,0) scale(" +
      scale * direction +
      "," +
      scale +
      ")";
  }
  function nextStop() {
    const ahead = (dir) =>
      dir > 0 ? steps.find((p) => p > x + 0.012) : steps.findLast((p) => p < x - 0.012);
    if (ahead(direction) === undefined) direction *= -1;
    target = ahead(direction) ?? steps[0];
    setState("roaming");
  }
  function measureStreet() {
    if (!row.clientWidth) return;
    const box = row.getBoundingClientRect(),
      port = viewport.getBoundingClientRect();
    width = box.width;
    size = walker.offsetWidth;
    const margin = (size * 0.53) / width;
    left = Math.max(0, (port.left - box.left) / width) + margin;
    right = Math.min(1, (port.right - box.left) / width) - margin;
    steps = entrances.filter((p) => p >= left && p <= right);
    if (steps.length < 2) steps = [left, right];
    if (visit !== -1) return;
    x = clamp(x, left, right);
    if (state === "roaming" && (!steps.includes(target) || (target - x) * direction < 0)) nextStop();
    place();
  }
  function lightShop(index) {
    effects.forEach((el, i) => el.classList.toggle("lit", i === index));
  }
  function strideTo(position, dt) {
    const dx = position - x;
    const speed = Math.abs(dx) / Math.max(0.001, dt);
    const run = clamp((speed - 0.044) / 0.38);
    const unit = size / width / poses.walk.viewBox.baseVal.width;
    const stride = Math.max(GAIT.S / GAIT.stance + run * 350, speed / (5 * unit));
    if (dx) direction = Math.sign(dx);
    x = position;
    phase = wrap(phase + Math.abs(dx) / (stride * unit));
    pose("walk");
    walkPose(phase, clamp(speed / 0.035), stride, run);
    place();
  }
  function greet() {
    pose("friendly");
    turn(rig.wave, WAVE_PIVOT, 0);
    place();
  }
  function approach(i) {
    const door = entrances[i];
    const side = door < left + 0.031 ? 1 : door > right - 0.031 ? -1 : Math.sign(x - door) || 1;
    const stop = door + side * 0.029;
    const distance = Math.abs(x - stop);
    start = x;
    target = stop;
    if (visit !== -1 && Math.abs(door - x) < 0.033) {
      setState("entering");
      return;
    }
    duration =
      visit === -1 ? Math.min(1.74, 0.13 + distance * 2.9) : Math.min(0.44, 0.1 + distance * 1.95);
    setState("approaching");
  }
  function follow() {
    if (visit !== -1 || modal.open) return;
    const i = hover !== -1 ? hover : focus;
    lightShop(i);
    if (reducedMotion.matches) return;
    if (i !== -1) approach(i);
    else if (state === "approaching" || state === "waiting") nextStop();
  }
  function drawBack(step, progress) {
    const swing = Math.sin(step * 2 * Math.PI);
    const h = 1 - Math.abs(swing);
    const door = doors[visit];
    const inside = progress > 0.61;
    const container = inside ? door : street;
    if (visitor.parentNode !== container)
      container.insertBefore(visitor, inside ? door.querySelector(".panel") : null);
    const scale = blend(1.32, 0.72, progress);
    const y = blend(474, 364, progress) - 3 * h;
    visitor.setAttribute("transform", "translate(" + x * length + " " + y + ") scale(" + scale + ")");
    visitor.setAttribute("visibility", "visible");
    visitor.style.filter = "brightness(" + (1 - 0.32 * ease((progress - 0.66) / 0.34)) + ")";
    back.setAttribute("transform", "translate(0 " + 3 * h + ") rotate(" + swing * 4 + " 0 -33)");
    heels.forEach((heel, i) => {
      const p = i ? swing : -swing;
      heel.setAttribute(
        "transform",
        "translate(0 " + -Math.max(0, p) * 13 + ") rotate(" + p * 6 + " 0 -32)",
      );
      sleeves[i].setAttribute("transform", "rotate(" + p * 24 + " " + (i ? 18 : -18) + " -46)");
    });
  }
  function hinge(i, amount) {
    const scale = Math.cos(amount * 1.46);
    panels[i].setAttribute("transform", "matrix(" + scale + " 0 0 1 " + pivots[i] * (1 - scale) + " 0)");
  }
  function hideBack() {
    visitor.setAttribute("visibility", "hidden");
    if (visitor.parentNode !== street) street.append(visitor);
    walker.style.opacity = "";
  }
  function enter(dt) {
    const t = clamp(elapsed / 0.39);
    const door = entrances[visit];
    const side = doors[visit].classList.contains("reverse") ? -1 : 1;
    hinge(visit, ease(t / 0.31) * (1 - ease((t - 0.73) / 0.27)));
    const position = blend(start, door + side * 0.0024, ease(t / 0.56));
    if (t < 0.24) {
      strideTo(position, dt);
      place(1 - 0.08 * ease(t / 0.24), 0.05 * ease(t / 0.24));
    } else {
      walker.style.opacity = "0";
      x = position;
      const walking = clamp((t - 0.24) / 0.54);
      drawBack(walking * 1.48, ease(walking));
    }
    if (t >= 1) {
      visitor.setAttribute("visibility", "hidden");
      setState("inside");
    }
  }
  function leave() {
    const t = clamp(elapsed / 0.48);
    hinge(visit, ease(t / 0.25) * (1 - ease((t - 0.64) / 0.36)));
    const p = ease((t - 0.18) / 0.8);
    x = blend(entrances[visit], target, p);
    walker.style.opacity = String(ease((t - 0.14) / 0.18));
    place(0.54 + 0.46 * p, 0.69 * (1 - p) + 0.04 * Math.sin(p * 3 * Math.PI));
    turn(rig.wave, WAVE_PIVOT, -18 * Math.sin(3 * Math.PI * p));
    if (t >= 1) {
      resetVisit();
      follow();
    }
  }
  function resetVisit() {
    if (visit !== -1) panels[visit].removeAttribute("transform");
    hideBack();
    visit = -1;
    delete modal.dataset.arrival;
    lightShop(-1);
    x = clamp(x, left, right);
    greet();
    nextStop();
  }
  function clearArrival() {
    arrival.abort();
    arrival = null;
  }
  function cancelArrival() {
    clearArrival();
    resetVisit();
    follow();
  }
  function finishArrival() {
    clearArrival();
    modal.dataset.arrival = "";
    showCampaign(visit);
  }
  function previewShop(i) {
    const { brand, id } = campaigns[i];
    const rect = shops[i].getBoundingClientRect();
    const stage = document.createElement("div");
    stage.className = "arrival";
    stage.setAttribute("aria-hidden", "true");
    stage.innerHTML = '<div class="veil"></div><div class="spotlight"></div><div class="deck"></div>';
    const deck = stage.querySelector(".deck");
    deck.style.setProperty("--photo", 'url("/town/' + id + '.webp")');
    for (const tile of [1, 2, 0]) {
      const card = document.createElement("div");
      const picture = document.createElement("div");
      picture.className = "picture tile" + tile;
      card.dataset.initial = brand[0];
      card.append(picture, brand);
      deck.append(card);
    }
    scene.after(stage);
    if (stage.showPopover) {
      stage.popover = "manual";
      stage.showPopover();
    }
    const card = deck.lastElementChild;
    const x = rect.left + rect.width / 2;
    const margin = Math.min(innerWidth / 2, card.offsetWidth * 1.5 + 10);
    const fanHeight = card.offsetHeight + 20;
    const below = rect.bottom + 28 + fanHeight;
    const base = rect.top < fanHeight + 28 && below < innerHeight - 16
      ? below
      : Math.max(rect.top - 28, fanHeight);
    const grow = Math.min(3, (innerWidth * 0.6) / card.offsetWidth);
    // Keep the frame on the shop, but shift the fan inward at the viewport edges.
    const frame = stage.querySelector(".spotlight").style;
    frame.top = Math.max(6, rect.top - 8) + "px";
    frame.bottom = Math.max(6, innerHeight - rect.bottom - 8) + "px";
    frame.left = Math.max(6, rect.left - 8) + "px";
    frame.right = Math.max(6, innerWidth - rect.right - 8) + "px";
    deck.style.left = x + "px";
    deck.style.top = base + "px";
    deck.style.setProperty("--nudge", clamp(x, margin, innerWidth - margin) - x + "px");
    deck.style.setProperty("--tx", innerWidth / 2 - x + "px");
    deck.style.setProperty("--ty", innerHeight / 2 - base + card.offsetHeight * grow / 2 + "px");
    deck.style.setProperty("--grow", grow);
    scene.classList.add("arriving");

    arrival = new AbortController();
    const { signal } = arrival;
    const top = window.scrollY;
    const left = viewport.scrollLeft;
    const veil = stage.querySelector(".veil");
    signal.onabort = () => {
      stage.remove();
      scene.classList.remove("arriving");
    };
    if (!veil.getAnimations().length) return finishArrival();
    veil.addEventListener("animationend", finishArrival, { signal });
    veil.addEventListener("animationcancel", finishArrival, { signal });
    deck.addEventListener("click", finishArrival, { signal });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" || e.key === "Tab") cancelArrival();
    }, { signal });
    document.addEventListener("pointerdown", (e) => {
      const path = e.composedPath();
      if (!path.includes(shops[i]) && !path.includes(deck)) cancelArrival();
    }, { signal, capture: true });
    window.addEventListener("resize", cancelArrival, { signal });
    window.addEventListener("scroll", () => {
      if (Math.abs(window.scrollY - top) > 4) cancelArrival();
    }, { signal });
    viewport.addEventListener("scroll", () => {
      if (Math.abs(viewport.scrollLeft - left) > 4) cancelArrival();
    }, { signal });
  }
  function openHouse(i) {
    if (arrival) {
      if (visit === i) return finishArrival();
      cancelArrival();
    }
    selectShop(i);
    if (visit !== -1) resetVisit();
    if (reducedMotion.matches || !width || !visible) {
      showCampaign(i);
      return;
    }
    if (entrances[i] < left || entrances[i] > right) {
      const shop = shops[i];
      viewport.scrollTo({
        left: shop.offsetLeft + (shop.offsetWidth - viewport.clientWidth) / 2,
        behavior: "instant",
      });
      measureStreet();
    }
    lightShop(i);
    visit = i;
    approach(i);
    previewShop(i);
  }
  function update(dt) {
    elapsed += dt;
    if (!width) return;
    switch (state) {
      case "roaming": {
        const remaining = Math.abs(target - x);
        const pace = ((GAIT.S / GAIT.stance) * size) / width / poses.walk.viewBox.baseVal.width / GAIT.T;
        const distance = Math.min(remaining, dt * pace * Math.min(1, Math.sqrt(remaining / 0.006)));
        strideTo(x + distance * direction, dt);
        if (remaining - distance < 0.00001) {
          x = target;
          greet();
          setState("resting");
        }
        break;
      }
      case "waiting":
      case "resting": {
        const t = clamp(elapsed / 0.94);
        if (t < 1 || elapsed < 1.04)
          turn(rig.wave, WAVE_PIVOT, -17 * Math.sin(Math.PI * t) * Math.sin(4 * Math.PI * t));
        if (state === "resting" && elapsed > 1.14) nextStop();
        break;
      }
      case "approaching": {
        const t = clamp(elapsed / duration);
        const ramp = 0.16;
        const edge = Math.min(t, 1 - t);
        const v = edge < ramp ? (edge * edge) / (2 * ramp) : edge - ramp / 2;
        const p = v / (1 - ramp);
        strideTo(blend(start, target, t < 0.5 ? p : 1 - p), dt);
        if (t >= 1) {
          if (visit !== -1) {
            start = x;
            setState("entering");
          } else {
            const i = hover !== -1 ? hover : focus;
            direction = Math.sign(entrances[i] - x) || direction;
            greet();
            setState("waiting");
          }
        }
        break;
      }
      case "entering":
        enter(dt);
        break;
      case "leaving":
        leave();
        break;
    }
  }
  function tick(time) {
    const dt = Math.max(0, (time - last) / 1000);
    const traveling = visit !== -1 || state === "approaching";
    update(traveling ? dt : Math.min(dt, 0.06));
    last = time;
    if (state === "inside" && !arrival) sync();
    else frameId = requestAnimationFrame(tick);
  }
  function sync() {
    if (arrival) {
      if (!visible || document.hidden || modal.open) cancelArrival();
      else if (reducedMotion.matches) finishArrival();
      else return;
    }
    if (visit !== -1 && (!visible || reducedMotion.matches || (modal.open && state === "leaving"))) {
      resetVisit();
    }
    const arriving = visit !== -1 && (state === "approaching" || state === "entering");
    if (!modal.open && arriving) {
      resetVisit();
      follow();
    } else if (!modal.open && state === "inside") {
      hideBack();
      const door = entrances[visit];
      direction = door + 0.03 <= right ? -1 : 1;
      target = door - direction * 0.029;
      greet();
      walker.style.opacity = "0";
      setState("leaving");
    }
    const enabled = !reducedMotion.matches && (!modal.open || arriving) && !document.hidden && visible;
    scene.classList.toggle("still", !enabled);
    if (enabled && !frameId) {
      measureStreet();
      last = performance.now();
      frameId = requestAnimationFrame(tick);
    } else if (!enabled && frameId) {
      cancelAnimationFrame(frameId);
      frameId = 0;
    }
  }
  function onMotionChange() {
    sync();
    if (!reducedMotion.matches) follow();
  }
  shops.forEach((button, i) => {
    button.onclick = () => openHouse(i);
    button.addEventListener("pointerenter", (e) => {
      if (e.pointerType === "touch") return;
      hover = i;
      focus = -1;
      follow();
    });
    button.addEventListener("pointerleave", () => {
      if (hover === i) {
        hover = -1;
        follow();
      }
    });
    button.addEventListener("focus", () => {
      if (button.matches(":focus-visible")) {
        focus = i;
        hover = -1;
        follow();
      }
    });
    button.addEventListener("blur", () => {
      if (focus === i) {
        focus = -1;
        follow();
      }
    });
  });
  reducedMotion.addEventListener("change", onMotionChange);
  document.addEventListener("visibilitychange", sync);
  viewport.addEventListener("scroll", measureStreet, { passive: true });
  new ResizeObserver(measureStreet).observe(row);
  new IntersectionObserver((entries) => {
    visible = entries.at(-1).isIntersecting;
    sync();
  }).observe(viewport);
  const monitor = new MutationObserver(sync);
  monitor.observe(modal, { attributes: true, attributeFilter: ["open"] });
  measureStreet();
  setState("roaming");
  pose(reducedMotion.matches ? "friendly" : "walk");
  walkPose(phase, 1);
  sync();
}
