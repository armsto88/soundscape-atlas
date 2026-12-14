// Session summary: a few numbers for one session, counted only from species whose
// BirdNET cut-off has been set by checking ("counting" in data.json), and for the
// tally also species with a call checked by ear. It opens once counting species
// cover COVERAGE of the session's calling time (species x five-minute spans, so a
// frog calling all night does not count for more than its time); until then a
// closed line says how far the checks are, and which species would help most.
// The dawn chorus order loads the detections of the hours around sunrise when
// the summary comes into view.

import { append, el, fmtClock, plural, MINUTE, HOUR } from "./util.js";
import { loadDetections, ACTIVITY_BIN_SEC } from "./data.js";
import { speciesThumb } from "./species.js";

const COVERAGE = 0.8;
const BIN = ACTIVITY_BIN_SEC * 1000;
const DAWN_BEFORE = 90 * MINUTE; // the dawn chorus: from this long before sunrise
const DAWN_AFTER = 45 * MINUTE;  // to this long after
const NIGHT = 6 * HOUR;          // species calling in the 6 hours before that called through the night
const ICON_PLAY = '<svg viewBox="0 0 12 14" aria-hidden="true"><path d="M1 1l10 6-10 6z"/></svg>';
const pct = (x) => `${Math.round(x * 100)}%`;
// like el(): skips empty entries and unpacks lists (the DOM's own append does neither)
const add = (node, ...children) => append(node, children);
const checkKey = (sp) => (sp.scientific || sp.name).toLowerCase(); // as in api/checks.json
// the check page, coming back here afterwards
const checkHref = (sp) => `#/check?${sp ? `species=${encodeURIComponent(checkKey(sp))}&` : ""}from=${encodeURIComponent(location.hash)}`;

// Who called in which five-minute spans, and the session's coverage.
function measure(session) {
  const spans = new Map(); // species -> Set of span starts
  const all = [];          // every published five-minute span
  for (const seg of session.segments) {
    for (let t = seg.start; t < seg.end; t += BIN) all.push(t);
    for (const h of seg.heard) {
      let set = spans.get(h.sp);
      if (!set) spans.set(h.sp, (set = new Set()));
      for (const bin of h.bins) set.add(seg.start + bin * BIN);
    }
  }
  let total = 0;
  let counted = 0;
  for (const [sp, set] of spans) {
    total += set.size;
    if (sp.counting) counted += set.size;
  }
  if (!total) return null;
  const heard = [...spans].map(([sp, set]) => ({ sp, spans: set, share: set.size / all.length, gain: set.size / total }))
    .sort((a, b) => b.spans.size - a.spans.size || a.sp.name.localeCompare(b.sp.name));
  return { all, heard, coverage: counted / total };
}

function coverageBar(coverage) {
  const bar = el("div", { class: "sum-bar", role: "img", "aria-label": `Checked species cover ${pct(coverage)} of the calling; the summary shows from ${pct(COVERAGE)}` },
    el("span", { class: "sum-fill" }), el("span", { class: "sum-mark" }));
  bar.firstChild.style.width = pct(Math.min(1, coverage));
  bar.lastChild.style.left = pct(COVERAGE);
  return bar;
}

export function renderSessionSummary(session, { onPlay }) {
  const m = measure(session);
  if (!m) return null; // nothing identified in this session
  const ready = m.coverage >= COVERAGE;
  const counting = m.heard.filter((h) => h.sp.counting);
  const waiting = m.heard.filter((h) => !h.sp.counting);
  const tally = m.heard.filter((h) => h.sp.counting || session.heard.get(h.sp)?.checked);
  const kinds = ["bird", "frog", "mammal", "reptile", "insect"].map((k) => [k, tally.filter((h) => h.sp.kind === k).length]).filter(([, n]) => n);

  const line = ready
    ? `${plural(tally.length, "species", "species")} · counted from checked species`
    : `waiting for checks · ${counting.length} of ${plural(m.heard.length, "species", "species")} ready to count`;
  const root = el("details", { class: "summary-block", open: ready },
    el("summary", {}, el("span", { class: "sum-title" }, "Session summary"), el("span", { class: "muted" }, line)));

  if (!ready) {
    const helps = waiting.slice(0, 3);
    add(root, 
      el("p", {}, "BirdNET names the species in these recordings automatically, and it makes mistakes. So this summary only counts species whose BirdNET results listeners have checked often enough to trust. (A ✓ beside a species means some of its calls were checked by ear; that alone doesn't make it ready to count.) It opens once the species ready to count make up most of what was heard here: 80% of the calling."),
      el("p", {}, `Ready to count so far: ${counting.length} of ${plural(m.heard.length, "species", "species")}, ${pct(m.coverage)} of the calling.`),
      coverageBar(m.coverage),
      helps.length ? el("h4", {}, "Checking these would help most") : null,
      helps.length ? el("ul", { class: "sum-helps" }, helps.map((h) => el("li", {},
        speciesThumb(h.sp),
        el("span", { class: "sum-help-name" }, el("b", {}, h.sp.name), el("small", { class: "muted" }, `heard ${pct(h.share)} of the time`)),
        el("a", { class: "btn", href: checkHref(h.sp) }, "Check")))) : null,
      el("p", { class: "muted" }, "Each check takes a few seconds: listen to a short clip and say whether BirdNET got it right. ",
        el("a", { href: checkHref(null) }, "Help check")));
    return root;
  }

  // ---- the summary ----------------------------------------------------------------
  const rise = session.sunrises.find((t) => t > session.start && t < session.end) || null;
  const birdsBySpan = new Map();
  for (const h of counting) {
    if (h.sp.kind !== "bird") continue;
    for (const t of h.spans) birdsBySpan.set(t, (birdsBySpan.get(t) || 0) + 1);
  }
  let busiest = null;
  for (const [t, n] of birdsBySpan) if (!busiest || n > busiest.n || (n === busiest.n && t < busiest.t)) busiest = { t, n };

  const firstSong = el("div", {});
  const tile = (big, label, small) => el("div", { class: "sum-tile" }, el("b", {}, big), el("span", {}, label), small ? el("small", {}, small) : null);
  const tiles = el("div", { class: "sum-tiles" },
    tile(String(tally.length), "species", kinds.length === 1 && kinds[0][0] === "bird" ? "all birds" : kinds.map(([k, n]) => plural(n, k)).join(", ")),
    rise ? el("div", { class: "sum-tile" }, el("b", {}, fmtClock(rise)), el("span", {}, "sunrise"), firstSong) : null,
    busiest ? tile(fmtClock(busiest.t), "busiest", `${plural(busiest.n, "bird species", "bird species")} in 5 min`) : null);

  // through the session: checked bird species per five minutes; checked frogs below
  const span = session.end - session.start;
  const x = (t) => `${(100 * (t - session.start)) / span}%`;
  const max = Math.max(1, ...birdsBySpan.values());
  const sky = el("div", { class: "sum-sky" });
  const nights = session.sunsets.map((set) => [set, session.sunrises.find((t) => t > set) || session.end]);
  const firstRise = session.sunrises[0];
  if (firstRise && !session.sunsets.some((t) => t < firstRise)) nights.push([session.start, firstRise]); // began after dark
  for (const [down, up] of nights) {
    const night = el("span", { class: "sum-night" });
    night.style.left = x(Math.max(session.start, down));
    night.style.width = `${(100 * (Math.min(session.end, up) - Math.max(session.start, down))) / span}%`;
    sky.append(night);
  }
  const bars = el("div", { class: "sum-bars" });
  for (const [t, n] of birdsBySpan) {
    const b = el("span", {});
    b.style.left = x(t);
    b.style.width = `${(100 * BIN) / span}%`;
    b.style.height = `${(100 * n) / max}%`;
    bars.append(b);
  }
  const frogSpans = new Set(counting.filter((h) => h.sp.frog).flatMap((h) => [...h.spans]));
  const strip = frogSpans.size ? el("div", { class: "sum-strip", role: "img", "aria-label": "When checked frogs called" }) : null;
  for (const t of frogSpans) {
    const s = el("span", {});
    s.style.left = x(t);
    s.style.width = `${(100 * BIN) / span}%`;
    strip.append(s);
  }
  const chart = el("figure", { class: "sum-chart" },
    el("div", { class: "sum-plot", role: "img", "aria-label": `Checked bird species calling in each five minutes, at most ${max}` }, sky, bars),
    strip,
    el("figcaption", { class: "muted" }, `Checked bird species calling in each five minutes (up to ${max})${strip ? "; below, when checked frogs called" : ""}. Night is shaded.`));

  const most = counting.slice(0, 6);
  const mostEl = most.length ? el("ul", { class: "sum-most" }, most.map((h) => {
    const fill = el("span", {});
    fill.style.width = pct(h.share);
    return el("li", {}, speciesThumb(h.sp), el("span", { class: "sum-most-name" }, h.sp.name, el("span", { class: "sum-most-bar" }, fill)), el("span", { class: "sum-most-pct" }, pct(h.share)));
  })) : null;

  const dawnEl = el("div", { class: "sum-dawn" });
  const notYet = waiting.slice(0, 6);
  add(root, 
    coverageBar(m.coverage),
    el("p", { class: "muted" }, `Counted from ${plural(counting.length, "species", "species")} whose BirdNET results have been checked by listeners, ${pct(m.coverage)} of the calling found here`,
      session.heard && tally.length > counting.length ? `, and ${plural(tally.length - counting.length, "species", "species")} with a call checked by ear` : "", ". ",
      el("a", { href: checkHref(null) }, "How checking works"), "."),
    tiles,
    el("h4", {}, "Through the session"), chart,
    rise ? [el("h4", {}, "Dawn chorus"), dawnEl] : null,
    mostEl ? [el("h4", {}, "Calling most of the time"), el("p", { class: "muted" }, "Share of the session's five-minute spans with at least one call."), mostEl] : null,
    notYet.length ? el("div", { class: "sum-waiting" },
      el("h4", {}, "Not counted yet"),
      el("p", { class: "muted" }, "Heard here too, but not yet checked enough to count."),
      el("p", { class: "sum-chips" }, notYet.map((h) => el("span", {}, h.sp.name)),
        waiting.length > notYet.length ? el("span", {}, `+ ${waiting.length - notYet.length} more`) : null),
      el("a", { class: "btn", href: checkHref(null) }, "Help check them")) : null);

  // the dawn chorus needs the calls themselves: loaded when the summary is near
  if (rise) {
    const load = () => dawnOrder(session, rise, counting).then((order) => {
      if (!order.first) {
        add(dawnEl, el("p", { class: "muted" }, "No checked bird called around sunrise."));
        return;
      }
      const before = Math.round((rise - order.first.t) / MINUTE);
      firstSong.replaceWith(el("small", {}, before > 0 ? `first song ${before} min before` : "first song after sunrise"));
      const rel = (t) => {
        const d = Math.round((t - rise) / MINUTE);
        return d < 0 ? `${-d} min before` : d > 0 ? `${d} min after` : "at sunrise";
      };
      const rows = order.joins.map((j) => el("li", {},
        el("span", { class: "sum-time" }, fmtClock(j.t)), el("span", { class: "sum-who" }, j.sp.name), el("span", { class: "sum-rel" }, rel(j.t)),
        el("button", { class: "sum-play", type: "button", "aria-label": `Play ${j.sp.name} at ${fmtClock(j.t)}`, html: ICON_PLAY,
          onclick: () => onPlay(j.seg, Math.max(0, j.sec - 2)) })));
      const sunAt = order.joins.findIndex((j) => j.t >= rise);
      rows.splice(sunAt < 0 ? rows.length : sunAt, 0, el("li", { class: "sum-sunrise" }, el("span", { class: "sum-time" }, fmtClock(rise)), el("span", { class: "sum-who" }, "Sunrise")));
      add(dawnEl, el("p", { class: "muted" }, "Who joined, and when: each checked bird's first call. ▶ plays from just before it."),
        el("ol", { class: "sum-order" }, rows),
        order.night.length ? el("p", { class: "muted" }, `${order.night.map((sp) => sp.name).join(", ")} called through the night as well.`) : null);
    }).catch(() => add(dawnEl, el("p", { class: "muted" }, "The calls around sunrise could not be loaded.")));
    if ("IntersectionObserver" in window) {
      const watch = new IntersectionObserver((entries) => {
        if (entries.some((e) => e.isIntersecting)) { watch.disconnect(); load(); }
      }, { rootMargin: "400px 0px" });
      requestAnimationFrame(() => watch.observe(root));
    } else {
      load();
    }
  }
  return root;
}

// Each counting bird's first call around sunrise; ones that also called in the
// night before are set apart.
async function dawnOrder(session, rise, counting) {
  const from = rise - DAWN_BEFORE;
  const to = rise + DAWN_AFTER;
  const birds = new Map(counting.filter((h) => h.sp.kind === "bird").map((h) => [h.sp.name, h]));
  const night = [...birds.values()].filter((h) => [...h.spans].some((t) => t >= from - NIGHT && t < from - BIN)).map((h) => h.sp);
  const hours = session.segments.filter((seg) => seg.end > from && seg.start < to);
  const lists = await Promise.all(hours.map((seg) => loadDetections(seg).then((list) => ({ seg, list }))));
  const first = new Map();
  for (const { seg, list } of lists) {
    for (const d of list) {
      const h = birds.get(d.common_name);
      if (!h || night.includes(h.sp)) continue;
      const t = seg.start + d.start_sec * 1000;
      if (t < from || t > to) continue;
      const seen = first.get(h.sp);
      if (!seen || t < seen.t) first.set(h.sp, { sp: h.sp, t, seg, sec: d.start_sec });
    }
  }
  const joins = [...first.values()].sort((a, b) => a.t - b.t).slice(0, 12);
  return { joins, first: joins[0] || null, night };
}
