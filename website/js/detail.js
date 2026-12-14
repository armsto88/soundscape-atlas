// The hour in detail, shown under a session's chart: big arrows to step
// through the session's hours, the spectrogram strip and one lane per species
// with its calls. Species list, zoom, the confident-only filter and the
// recording notes sit in a collapsed "More" section.
//
// On phones this is also the full player (the bar's title opens it): while its
// hour plays, it shows the bird calling now (else the last one heard, else the
// hour's own plate), −15 / +30 s around Pause, and the sleep timer.
//
// With many species, the busiest few get lanes and the rest fold into one
// "+ N more species" lane that opens into a lane for each. Species checked by
// ear, or heard with high confidence, keep a lane even if they called once.
// Lanes are ordered by call count.

import { el, pct, fmtClock, fmtTime, fmtInt, plural, humanize, showTip, hideTip, hideTipSoon, clamp, info, isPhone } from "./util.js";
import { loadDetections } from "./data.js";
import { createSaveControl } from "./library.js";
import { loadWeather, hourWeather } from "./weather.js";
import { createSleepControl } from "./player.js";

const MAX_LANES = 8;
const ICON_PLAY = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 4.5v15l12-7.5z"/></svg>';
const ICON_PAUSE = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 4h4.5v16H6zM13.5 4H18v16h-4.5z"/></svg>';
const ICON_BACK = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4.5 12a7.5 7.5 0 1 0 2.2-5.3M4.5 4v4h4"/></svg>';
const ICON_AHEAD = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3M19.5 4v4h-4"/></svg>';
const ICON_COMMENT = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5h16v11H9l-5 4z"/></svg>';
const BIRD_KIND = { calling: "Calling now", heard: "Last heard", hour: "Most heard this hour" };
const CONFIDENT = 0.9;
const KHZ_TOP = 12;
export const BIRDNET_CREDIT = "Species identified automatically by BirdNET+ V3.0 (Cornell Lab of Ornithology and Chemnitz University of Technology). May contain errors.";

// remembered while the page is open, from hour to hour
let expanded = false;

// Spectrogram contrast: one slider, from the image as drawn (0) to strong (100),
// kept in this browser. The spectrograms are pale (calls sit in light greys), so
// it darkens the greys while the faintest hiss stays white: darkness times g,
// above a floor t. CSS brightness(b) then contrast(c) gives exactly that line
// with c = 2g − 1 − 2gt and b = g / c (white stays white), in every browser.
const CONTRAST_KEY = "specContrast";
let contrast = 0;
try {
  contrast = clamp(Math.round(Number(localStorage.getItem(CONTRAST_KEY)) || 0), 0, 100);
} catch {
  // no storage here: start from the image as drawn
}
function applyContrast() {
  const s = contrast / 100;
  const g = 1 + 3 * s;
  const t = 0.05 * s;
  const c = 2 * g - 1 - 2 * g * t;
  const root = document.documentElement.style;
  root.setProperty("--spec-b", (g / c).toFixed(4));
  root.setProperty("--spec-c", c.toFixed(4));
}
applyContrast();
const byCalls = (a, b) => b.calls - a.calls || a.name.localeCompare(b.name);
// an hour with no detections file: BirdNET heard nothing it could name there,
// or (no detections anywhere in its session) it hasn't been through BirdNET yet
const notIdentified = (seg) => (seg.session && seg.session.analysed
  ? "BirdNET named no species in this hour."
  : "Species have not been identified for this hour yet.");

// focusName(): the species picked on the page, whose lane each hour opens on.
export function createDetail(ctx, { onSelect, onCommentTime, focusName = () => null }) {
  const player = ctx.player;
  let seg = null;
  let zoom = 1;
  let focus = null;
  let detections = [];
  let shownNames = new Set(); // species with a lane of their own, as last drawn

  // ---- header: arrows, title, play ------------------------------------------
  const prevBtn = el("button", { class: "arrow-btn", type: "button", onclick: () => step(-1) });
  const nextBtn = el("button", { class: "arrow-btn", type: "button", onclick: () => step(1) });
  const title = el("h4", { class: "detail-title" });
  const sub = el("p", { class: "detail-sub muted" });
  const weatherLine = el("p", { class: "detail-weather", hidden: true });
  const playBtn = el("button", { class: "btn btn-primary", type: "button", onclick: () => {
    if (!seg) return;
    if (player.segment === seg) player.toggle();
    else player.load(seg, { autoplay: true });
  } });
  const head = el("div", { class: "detail-head" }); // filled once the help and the actions exist (below)

  // ---- timeline ----------------------------------------------------------------
  // (touch: a sideways swipe on the header, or on the spectrogram when not
  // zoomed, moves to the next or previous hour; see swipeHours below)
  const left = el("div", { class: "tl-left" });
  const inner = el("div", { class: "tl-inner" });
  const scroll = el("div", { class: "tl-scroll" }, inner);
  const tl = el("div", { class: "tl" }, left, scroll);
  const specAxis = el("div", { class: "spec-axis" });
  for (let k = 2; k <= KHZ_TOP; k += 2) specAxis.append(el("span", { style: { top: pct(KHZ_TOP - k, KHZ_TOP) } }, `${k} kHz`));
  const specNote = el("div", { class: "spec-note", hidden: true }, "No spectrogram image for this hour yet.");
  const spec = el("div", { class: "tl-spec" }, specNote);
  const lanesLeft = el("div", { class: "lanes-left" });
  const lanesRight = el("div", { class: "lanes-right" });
  const axis = el("div", { class: "tl-axis" });
  const playhead = el("div", { class: "playhead", hidden: true });
  left.append(specAxis, lanesLeft, el("div", { class: "tl-axis-left" }));

  // touch: swipe the hour sideways, like turning a page
  const swipeHours = (zone, enabled = () => true) => {
    let x0 = null;
    let y0 = 0;
    zone.addEventListener("pointerdown", (event) => {
      if (event.pointerType === "mouse" || !enabled()) return;
      x0 = event.clientX;
      y0 = event.clientY;
    });
    zone.addEventListener("pointerup", (event) => {
      if (x0 === null) return;
      const dx = event.clientX - x0;
      const dy = event.clientY - y0;
      x0 = null;
      if (Math.abs(dx) > 60 && Math.abs(dx) > 1.5 * Math.abs(dy)) step(dx < 0 ? 1 : -1);
    });
    zone.addEventListener("pointercancel", () => { x0 = null; });
  };
  swipeHours(head);
  swipeHours(spec, () => zoom === 1);
  inner.append(spec, lanesRight, axis, playhead);
  const lanesNote = el("p", { class: "lanes-note muted", hidden: true });
  const help = info("the hour view",
    el("p", {}, "The strip at the top is a spectrogram of the hour: time runs from left to right, pitch rises from 0 to 12 kHz, and louder sound is darker."),
    el("p", {}, "Below it, each lane is one species, and each mark a call or a run of calls found by BirdNET. Stronger marks are surer; green, full-height marks were checked by ear (✓). Click a mark to hear it, or anywhere else to listen from there."),
    el("p", {}, isPhone()
      ? "Lanes run from most to fewest calls. When many species called, some fold into “+ N more species”. More has every species, zoom, a filter and notes on the recording."
      : "Lanes run from most to fewest calls. When many species called, some fold into “+ N more species”. Zoom is above the spectrogram; More has every species, a filter and notes on the recording."));

  inner.addEventListener("click", (event) => {
    if (!seg || event.target.closest(".mark")) return;
    const r = inner.getBoundingClientRect();
    player.load(seg, { autoplay: true, at: clamp((event.clientX - r.left) / r.width, 0, 1) * seg.durationSec });
  });

  // ---- more ----------------------------------------------------------------------
  const zoomBtns = [1, 2, 4, 8].map((z) => el("button", { class: `seg-btn${z === 1 ? " active" : ""}`, type: "button", "aria-pressed": String(z === 1), onclick: () => setZoom(z) }, `${z}×`));
  const zoomGroup = el("div", { class: "seg-group", role: "group", "aria-label": "Zoom" }, zoomBtns);
  // the spectrogram's contrast, and "Normal" to put it back
  const contrastInput = el("input", {
    type: "range", min: "0", max: "100", step: "1", value: String(contrast), "aria-label": "Spectrogram contrast",
    oninput: (event) => setContrast(Number(event.target.value)),
  });
  const contrastReset = el("button", { class: "linklike contrast-reset", type: "button", onclick: () => setContrast(0) }, "Normal");
  const contrastGroup = el("span", { class: "spec-contrast" },
    el("label", {}, el("span", { class: "muted" }, "Contrast"), contrastInput), contrastReset);
  function setContrast(value) {
    contrast = clamp(Math.round(value), 0, 100);
    applyContrast();
    try {
      localStorage.setItem(CONTRAST_KEY, String(contrast));
    } catch {
      // a private window: it lasts until the page closes
    }
    showContrast();
  }
  function showContrast() {
    if (Number(contrastInput.value) !== contrast) contrastInput.value = String(contrast);
    contrastInput.setAttribute("aria-valuetext", contrast ? `${contrast} of 100` : "Normal");
    contrastReset.hidden = contrast === 0;
  }
  showContrast();
  // Wide screens: contrast and zoom sit right above the spectrogram. Phones: in More (a swipe there turns the hour).
  const wide = !isPhone();
  const zoomBar = wide ? el("div", { class: "detail-zoom" }, contrastGroup, el("span", { class: "muted" }, "Zoom"), zoomGroup) : null;
  const confidentOnly = el("input", { type: "checkbox", onchange: () => renderLanes() });
  const speciesList = el("ul", { class: "species" });
  const notes = el("dl", { class: "notes" });
  const more = el("details", { class: "more" },
    el("summary", {}, wide ? "More: all species, filter, recording notes" : "More: all species, zoom, contrast, filter, recording notes"),
    el("div", { class: "more-body" },
      el("div", { class: "more-controls" },
        wide ? null : zoomGroup,
        wide ? null : contrastGroup,
        el("label", { class: "check" }, confidentOnly, ` Only confident detections (${Math.round(CONFIDENT * 100)}% or checked by ear)`),
        el("span", { class: "legend muted" }, el("i", { class: "swatch" }), " BirdNET  ", el("i", { class: "swatch checked" }), " checked by ear")),
      el("div", { class: "more-cols" },
        el("div", {}, el("h5", {}, "All species this hour"), speciesList),
        el("div", {}, el("h5", {}, "About the recording"), notes)),
      el("p", { class: "credit" }, BIRDNET_CREDIT)));

  const save = createSaveControl("hour");
  const comment = el("button", { class: "btn comment-action", type: "button", onclick: () => {
    if (!seg) return;
    const at = player.segment === seg ? (player.pendingSeek ?? player.currentTime) : 0;
    onCommentTime(seg, at);
  } }, "Comment at time");
  // Wide screens: one row, the help by the title and Comment and Save before
  // Play. Phones: the arrows and title; while this hour plays, the bird of the
  // moment with Comment and Save as icons beside it, and Pause between −15 and
  // +30 s by the sleep timer; otherwise Play across, the two icons beside it.
  // (The help is in "How to read this page" at the end of the tab.)
  let actions = null;
  let listen = null; // phones: the parts shown while this hour is the one playing
  if (isPhone()) {
    head.append(prevBtn, el("div", { class: "detail-heading" }, title, sub, weatherLine), nextBtn);
    const jump = (sec, icon, label) => el("button", {
      class: "jump-btn", type: "button", "aria-label": label, title: label,
      html: `${icon}<small>${Math.abs(sec)}</small>`,
      onclick: () => player.seek(player.currentTime + sec),
    });
    listen = {
      img: el("img", { alt: "" }),
      kind: el("span", { class: "detail-bird-kind" }),
      name: el("span", { class: "detail-bird-name" }),
      back: jump(-15, ICON_BACK, "Back 15 seconds"),
      ahead: jump(30, ICON_AHEAD, "Forward 30 seconds"),
      sleep: createSleepControl(player, { label: "Sleep", below: true }),
      shown: null,
    };
    listen.ring = el("span", { class: "detail-bird-ring", "aria-hidden": "true" }, listen.img);
    listen.bird = el("div", { class: "detail-bird", hidden: true }, listen.ring, el("p", { class: "detail-bird-text" }, listen.kind, listen.name));
    comment.innerHTML = ICON_COMMENT;
    comment.classList.add("icon-action");
    comment.setAttribute("aria-label", "Comment at this moment");
    comment.title = "Comment at this moment";
    listen.tools = el("div", { class: "detail-icons" }, comment, save.el);
  } else {
    head.classList.add("wide");
    head.append(prevBtn,
      el("div", { class: "detail-heading" }, el("div", { class: "detail-title-row" }, title, help.button), sub, weatherLine),
      el("div", { class: "detail-tools" }, comment, save.el),
      playBtn, nextBtn);
  }
  const transport = listen ? el("div", { class: "detail-transport" }, listen.back, playBtn, listen.ahead, listen.sleep.el) : null;
  const root = el("div", { class: "detail" }, head, listen ? listen.bird : null, transport, actions, help.panel, zoomBar, tl, lanesNote, more);

  function setZoom(z) {
    const r = scroll.getBoundingClientRect();
    const centre = (scroll.scrollLeft + r.width / 2) / inner.getBoundingClientRect().width;
    zoom = z;
    tl.classList.toggle("zoomed", z > 1); // zoomed, the spectrogram scrolls sideways instead of swiping hours
    inner.style.width = `${z * 100}%`;
    zoomBtns.forEach((b, i) => {
      b.classList.toggle("active", [1, 2, 4, 8][i] === z);
      b.setAttribute("aria-pressed", String([1, 2, 4, 8][i] === z));
    });
    scroll.scrollLeft = centre * inner.getBoundingClientRect().width - r.width / 2;
  }

  function step(dir) {
    if (!seg) return;
    const list = seg.session.segments;
    const next = list[list.indexOf(seg) + dir];
    if (next) onSelect(next);
  }

  function renderLanes() {
    lanesLeft.innerHTML = "";
    lanesRight.innerHTML = "";
    speciesList.innerHTML = "";
    const visible = detections.filter((d) => !confidentOnly.checked || d.checked || d.confidence >= CONFIDENT);
    const counts = new Map();
    for (const d of visible) {
      const e = counts.get(d.common_name) || { name: d.common_name, calls: 0, bouts: 0, checked: 0, frog: d.frog, kind: d.kind, best: 0 };
      e.calls += d.n;
      e.bouts += 1;
      if (d.checked) e.checked += 1;
      e.best = Math.max(e.best, d.confidence);
      counts.set(d.common_name, e);
    }
    const ranked = [...counts.values()].sort(byCalls);
    if (focus && !counts.has(focus)) focus = null;
    tl.classList.toggle("has-focus", Boolean(focus));
    lanesNote.hidden = true;
    if (!detections.length || !visible.length) {
      lanesNote.hidden = false;
      lanesNote.textContent = !seg.detections_url ? notIdentified(seg)
        : !detections.length ? "No detections in this hour." : "Nothing passes the confident filter in this hour.";
      sub.textContent = subText(0);
      return;
    }
    // which species get a lane: all of them when opened, otherwise the busiest,
    // with sure ones (checked by ear, or 90% and up) ahead of uncertain ones
    const many = ranked.length > MAX_LANES;
    const folded = many && !expanded;
    const sure = (s) => (s.checked > 0 || s.best >= CONFIDENT ? 1 : 0);
    // the focused species always keeps its lane
    const isFocus = (s) => (s.name === focus ? 1 : 0);
    const named = folded
      ? [...ranked].sort((a, b) => isFocus(b) - isFocus(a) || sure(b) - sure(a) || byCalls(a, b)).slice(0, MAX_LANES - 1).sort(byCalls)
      : ranked;
    shownNames = new Set(named.map((s) => s.name));
    const laneOf = new Map(named.map((s, i) => [s.name, i]));
    const others = ranked.filter((s) => !shownNames.has(s.name));
    tl.classList.toggle("expanded", many && expanded);
    const rows = named.map((s) => ({ label: s.name, kind: s.kind, calls: s.calls, name: s.name }));
    if (others.length) rows.push({ label: `+ ${plural(others.length, "more species", "more species")}`, calls: others.reduce((n, s) => n + s.calls, 0), fold: true });
    else if (many) rows.push({ label: "Show fewer", collapse: true });
    for (const row of rows) {
      const toggle = row.fold || row.collapse;
      lanesLeft.append(el("button", {
        class: `lane-name${toggle ? " fold" : ""}${focus === row.name ? " focus" : ""}`,
        type: "button",
        "data-name": row.name || null,
        "aria-expanded": toggle ? String(Boolean(row.collapse)) : null,
        onclick: () => (toggle ? setExpanded(Boolean(row.fold)) : setFocus(row.name)),
      }, el("span", {}, row.label, row.kind && row.kind !== "bird" ? el("small", {}, row.kind) : null), row.calls != null ? el("b", {}, fmtInt(row.calls)) : null));
      // on phones the name column is hidden and each lane carries its name as a caption
      lanesRight.append(el("div", { class: "lane-track" },
        el("button", {
          class: `lane-caption${toggle ? " fold" : ""}${focus === row.name ? " focus" : ""}`,
          type: "button",
          tabindex: "-1",
          "data-name": row.name || null,
          onclick: (event) => {
            event.stopPropagation();
            if (toggle) setExpanded(Boolean(row.fold));
            else setFocus(row.name);
          },
        }, row.label, row.kind && row.kind !== "bird" ? ` (${row.kind})` : "", row.calls != null ? el("b", {}, ` ${fmtInt(row.calls)}`) : null)));
    }
    const tracks = lanesRight.children;
    const duration = seg.durationSec;
    for (const d of visible) {
      const track = tracks[laneOf.has(d.common_name) ? laneOf.get(d.common_name) : named.length];
      if (!track) continue;
      const start = clamp(d.start_sec, 0, duration);
      const end = clamp(Number.isFinite(d.end_sec) ? d.end_sec : start + 3, start, duration);
      const label = `${d.common_name}${d.kind && d.kind !== "bird" ? ` (${d.kind})` : ""} · ${fmtTime(start)}${end - start > 3.5 ? `–${fmtTime(end)}` : ""} · ${d.n > 1 ? `${d.n} calls, best ` : ""}${Math.round(d.confidence * 100)}% · ${d.checked ? "checked by ear" : "BirdNET, not checked"}`;
      track.append(el("button", {
        class: `mark${d.checked ? " checked" : ""}${focus === d.common_name ? " focus" : ""}`,
        type: "button",
        tabindex: "-1",
        "aria-label": label,
        style: { left: pct(start, duration), width: `max(2px, ${pct(end - start, duration)})`, opacity: String(0.35 + 0.65 * d.confidence) },
        onclick: (event) => {
          event.stopPropagation();
          player.load(seg, { autoplay: true, at: Math.max(0, start - 2) });
        },
        onpointerenter: (event) => {
          if (event.pointerType === "mouse") showTip(label, event.currentTarget);
        },
        onpointerleave: (event) => {
          if (event.pointerType === "mouse") hideTip();
        },
        onpointerdown: (event) => {
          if (event.pointerType === "mouse") return;
          showTip(label, event.currentTarget); // a tap plays the call; show what it is for a moment
          hideTipSoon();
        },
      }));
    }
    for (const s of ranked) {
      speciesList.append(el("li", {}, el("button", { class: `species-row${focus === s.name ? " focus" : ""}`, type: "button", onclick: () => setFocus(s.name) },
        el("span", {}, s.name, s.kind && s.kind !== "bird" ? el("small", {}, ` ${s.kind}`) : null, s.checked ? el("i", { class: "tick", role: "img", "aria-label": "checked by ear" }, " ✓") : null),
        el("span", { class: "species-count" }, fmtInt(s.calls)))));
    }
    sub.textContent = subText(ranked.length);
  }
  function setFocus(name) {
    focus = focus === name ? null : name;
    if (focus && !shownNames.has(focus)) expanded = true; // picked from the list: give it its own lane
    renderLanes();
  }
  function setExpanded(value) {
    expanded = value;
    renderLanes();
  }
  function subText(nSpecies) {
    // phones: no sun times here (the chart above marks them), so the line fits between the arrows
    const sun = isPhone() ? "" : seg.period === "dawn" && seg.sunrise ? `sunrise ${seg.sunrise}` : seg.period === "dusk" && seg.sunset ? `sunset ${seg.sunset}` : "";
    return [humanize(seg.period), sun, seg.detections_url ? plural(nSpecies, "species", "species") : ""].filter(Boolean).join(" · ");
  }

  function onState() {
    if (!seg) return;
    const mine = player.segment === seg;
    const playing = mine && player.isPlaying;
    if (listen) renderListen(mine);
    if (playBtn.dataset.playing !== String(playing)) {
      playBtn.dataset.playing = String(playing);
      playBtn.replaceChildren(el("span", { class: "btn-icon", html: playing ? ICON_PAUSE : ICON_PLAY }), playing ? "Pause" : "Play");
    }
    playBtn.disabled = !seg.public_url;
    playhead.hidden = !mine;
    // the lanes of the species calling right now take on a little ochre
    const now = new Set(mine ? player.calling.map((d) => d.common_name) : []);
    for (const b of lanesLeft.children) b.classList.toggle("calling", now.has(b.dataset.name));
    for (const c of lanesRight.querySelectorAll(".lane-caption")) c.classList.toggle("calling", now.has(c.dataset.name));
    if (!mine) return;
    const frac = seg.durationSec ? clamp(player.currentTime / seg.durationSec, 0, 1) : 0;
    playhead.style.left = `${(frac * 100).toFixed(3)}%`;
    if (zoom > 1 && player.isPlaying) {
      const xPx = frac * inner.getBoundingClientRect().width;
      if (xPx < scroll.scrollLeft || xPx > scroll.scrollLeft + scroll.clientWidth * 0.9) scroll.scrollLeft = Math.max(0, xPx - scroll.clientWidth * 0.2);
    }
  }
  player.addEventListener("state", onState);

  // phones, while this hour is the one playing: the bird of the moment, the jumps and the sleep timer
  function renderListen(mine) {
    const bird = mine ? player.bird : null;
    listen.bird.hidden = !bird;
    listen.back.hidden = !mine;
    listen.ahead.hidden = !mine;
    listen.sleep.el.hidden = !mine;
    transport.classList.toggle("playing-here", mine);
    // Comment and Save: beside the bird while it plays, else beside Play
    const home = bird ? listen.bird : transport;
    if (listen.tools.parentElement !== home) home.append(listen.tools);
    if (!bird) return;
    const key = `${bird.kind}|${bird.name}`;
    if (listen.shown === key) return;
    listen.shown = key;
    if (listen.img.getAttribute("src") !== bird.image) listen.img.src = bird.image;
    listen.ring.classList.toggle("calling", bird.kind === "calling");
    listen.kind.textContent = BIRD_KIND[bird.kind];
    listen.kind.classList.toggle("calling", bird.kind === "calling");
    listen.name.textContent = bird.name;
  }

  return {
    el: root,
    show(next) {
      if (seg === next) return;
      seg = next;
      save.show(next.segment_id);
      weatherLine.hidden = true;
      loadWeather(seg.session).then(() => {
        if (seg !== next) return;
        weatherLine.textContent = hourWeather(seg);
        weatherLine.hidden = !weatherLine.textContent;
      });
      focus = focusName() || null;
      const list = seg.session.segments;
      const i = list.indexOf(seg);
      const prev = list[i - 1];
      const after = list[i + 1];
      prevBtn.disabled = !prev;
      nextBtn.disabled = !after;
      prevBtn.innerHTML = "";
      nextBtn.innerHTML = "";
      prevBtn.append(el("span", { class: "arrow" }, "‹"), el("span", {}, prev ? fmtClock(prev.start) : "start"));
      nextBtn.append(el("span", {}, after ? fmtClock(after.start) : "end"), el("span", { class: "arrow" }, "›"));
      prevBtn.setAttribute("aria-label", prev ? `Previous hour, ${fmtClock(prev.start)}` : "No earlier hour");
      nextBtn.setAttribute("aria-label", after ? `Next hour, ${fmtClock(after.start)}` : "No later hour");
      title.textContent = `${fmtClock(seg.start)}–${fmtClock(seg.end)}`;
      sub.textContent = subText(0);

      spec.querySelector("img")?.remove();
      specNote.hidden = true;
      if (seg.spectrogram_url) {
        const img = el("img", { src: seg.spectrogram_url, alt: "Spectrogram of the hour, 0 to 12 kHz", draggable: "false" });
        img.addEventListener("error", () => { img.remove(); specNote.hidden = false; });
        spec.prepend(img);
      } else specNote.hidden = false;

      axis.innerHTML = "";
      const dur = seg.durationSec;
      const narrow = (inner.clientWidth || 800) < 520;
      const tickStep = dur > 1800 ? (narrow ? 1200 : 600) : dur > 600 ? (narrow ? 600 : 300) : 60;
      for (let s = 0; s <= dur; s += tickStep) axis.append(el("span", { style: { left: pct(s, dur) } }, fmtClock(seg.start + s * 1000)));

      const session = seg.session.meta || {};
      const rows = [["Recorder", session.recorder], ["Microphones", session.microphones], ["Recordist", session.operator], ["Licence", humanize(session.license)],
        ["Weather", session.weather_notes], ["Field notes", session.field_notes], ["Notes", seg.notes], ["Recording", seg.segment_id]].filter(([, v]) => v && String(v).trim());
      notes.innerHTML = "";
      for (const [k, v] of rows) notes.append(el("dt", {}, k), el("dd", {}, v));

      detections = [];
      renderLanes();
      lanesNote.hidden = false;
      lanesNote.textContent = seg.detections_url ? "Loading detections…" : notIdentified(seg);
      const current = seg;
      loadDetections(seg).then((list) => {
        if (seg !== current) return;
        detections = list;
        focus = focus || focusName() || null; // the empty first drawing let go of it
        renderLanes();
      }).catch(() => {
        if (seg === current) lanesNote.textContent = "Could not load the detections for this hour.";
      });
      onState();
    },
    // the species picked on the page changed
    setFocus(name) {
      focus = name || null;
      if (seg) renderLanes();
    },
    destroy() {
      player.removeEventListener("state", onState);
      if (listen) listen.sleep.destroy();
      hideTip();
    },
  };
}
