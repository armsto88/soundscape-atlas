// Entry point: loads the index, mounts the player and routes by URL hash:
// #/ (atlas), #/site/<id>?at=<segment id> (a place, opened at an hour;
// &t=<seconds> also cues the player there), #/about, #/species, #/check (help check
// BirdNET's species, js/check.js), #/library. Old #/hour/<segment id> links, and ?segment=<id> links from the
// previous site, open the place at that hour.

import { el, PHONE_MEDIA } from "./util.js";
import { loadModel } from "./data.js";
import { player, placeSuggestion } from "./player.js";
import { mountNowPlaying } from "./nowplaying.js";
import { offerInstall } from "./install.js";
import { startAnalytics, trackPage } from "./analytics.js";
import { mountAccountMenu, renderLibrary } from "./library.js";
import { renderAdmin } from "./admin.js";
import * as atlas from "./atlas.js";
import * as site from "./site.js";
import { renderSpeciesIndex } from "./speciesindex.js";
import { renderCheck } from "./check.js";
import { onThemeChange } from "./theme.js";

const state = { model: null, atlasView: null, atlasOpen: null, atlasSelected: null, current: null, featured: null };
const ctx = {
  player,
  state,
  // what the idle player bar offers: a screen's own choice, or (null) the
  // featured place's best moment, picked once a visit
  suggest(suggestion) {
    player.suggest(suggestion || state.featured);
  },
  navigate(hash) {
    if (location.hash !== hash) location.hash = hash;
  },
  // change the address without re-rendering (e.g. moving through hours),
  // keeping the entry's mark (see render)
  replace(hash) {
    if (location.hash !== hash) history.replaceState(history.state, "", hash);
  },
  revisit: false,   // this page was reached with Back or Forward, not a link (see render)
  redrawing: false, // this page is being drawn again in place: keep the scroll, don't jump
  // draw the page again in place (the atlas does on a change of colours)
  redraw() {
    render({ redraw: true });
  },
};

function parseRoute() {
  const raw = location.hash.replace(/^#\/?/, "");
  const [path, query = ""] = raw.split("?");
  const [name, ...rest] = path.split("/");
  const params = Object.fromEntries(new URLSearchParams(query));
  params.id = decodeURIComponent(rest.join("/"));
  return { name: name || "atlas", params };
}

function render({ redraw = false } = {}) {
  const main = document.getElementById("main");
  const route = parseRoute();
  if (route.name === "hour" && state.model) {
    const seg = state.model.segmentsById.get(route.params.id);
    location.replace(seg ? `#/site/${encodeURIComponent(seg.site.id)}?at=${encodeURIComponent(seg.segment_id)}` : "#/");
    return;
  }
  if (state.current && state.current.destroy) state.current.destroy();
  state.current = null;
  const keepY = window.scrollY; // emptying the page scrolls it to the top: a redraw goes back
  main.innerHTML = "";
  document.body.dataset.screen = route.name;
  for (const link of document.querySelectorAll(".topbar nav a")) {
    link.classList.toggle("active", link.dataset.route === ({ site: "atlas", check: "species" }[route.name] || route.name));
  }
  // the tab bar on phones: a place belongs to the atlas, checking to Species; About and admin live under Library there
  const tab = { site: "atlas", species: "species", check: "species", library: "library", about: "library", admin: "library" }[route.name] || "atlas";
  for (const link of document.querySelectorAll(".tabbar a")) {
    const on = link.dataset.tab === tab;
    link.classList.toggle("active", on);
    if (on) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
  if (!state.model) return;
  ctx.suggest(null); // each screen starts from the featured place, and may offer its own
  // Back or Forward, or a link? Every history entry drawn here gets a mark, so
  // an entry that already has one is being visited again.
  ctx.revisit = Boolean(history.state && history.state.seen);
  if (!ctx.revisit) history.replaceState({ ...(history.state || {}), seen: true }, "");
  ctx.redrawing = redraw;
  const toTop = () => {
    if (!redraw) window.scrollTo(0, 0);
  };

  let title = "Soundscape Atlas";
  let path = "/";
  if (route.name === "site") {
    state.current = site.render(main, state.model, route.params, ctx);
    const s = state.model.sites.get(route.params.id);
    if (s) title = `${s.site_name} · Soundscape Atlas`;
    path = s ? `/site/${encodeURIComponent(s.id)}` : "/not-found";
    if (!route.params.at) toTop();
  } else if (route.name === "about") {
    renderAbout(main);
    title = "About · Soundscape Atlas";
    path = "/about";
    toTop();
  } else if (route.name === "species") {
    renderSpeciesIndex(main, state.model);
    title = "Species · Soundscape Atlas";
    path = "/species";
    toTop();
  } else if (route.name === "check") {
    state.current = renderCheck(main, state.model, route.params);
    title = "Help check · Soundscape Atlas";
    path = "/check";
    toTop();
  } else if (route.name === "library") {
    renderLibrary(main, state.model, route.params);
    title = "My library · Soundscape Atlas";
    path = "/library";
    toTop();
  } else if (route.name === "admin") {
    renderAdmin(main, state.model);
    title = "Administration · Soundscape Atlas";
    path = null;
    toTop();
  } else {
    state.current = atlas.render(main, state.model, route.params, ctx);
  }
  ctx.redrawing = false;
  if (redraw) window.scrollTo(0, keepY);
  document.title = title;
  if (path !== null) trackPage(path, title);
}

function renderAbout(main) {
  main.append(el("article", { class: "page prose" },
    el("h1", {}, "About"),
    el("p", {}, "Soundscape Atlas is a growing archive of natural soundscapes, recorded from dusk till dawn. A recorder is left out from the afternoon, through the night and into the next morning, to hear how a place sounds as day turns to night and back again. The aim is to record in as many places as possible, so the map will keep growing."),
    el("p", {}, "Each recording session is cut into clock hours, and the hours here are the ones chosen for publication."),
    // a plain link: no Facebook widget, so nothing of Meta's loads here
    el("p", {}, "New places and recordings are posted on ",
      el("a", { href: "https://www.facebook.com/profile.php?id=61597097846217", target: "_blank", rel: "noopener" }, "Facebook ↗"), "."),
    el("p", {}, "The species on each hour's timeline were identified automatically by BirdNET+ V3.0 (Cornell Lab of Ornithology and Chemnitz University of Technology) and may contain errors. Species marked as checked by ear have been confirmed by a person. ",
      el("a", { href: "#/check?from=%23%2Fabout" }, "You can help check them"), "."),
    el("p", {}, "Bird plates are hand-cut 1800s illustrations by John Gould and others, from the Fugleramme project (CC BY-SA 4.0). Frogs are drawn in the same style from openly licensed photos (CC BY-SA 4.0). ",
      el("a", { href: "art/birds/CREDITS.md" }, "Bird credits"), " · ", el("a", { href: "art/frogs/CREDITS.md" }, "Frog credits"),
      " · ", el("a", { href: "art/mammals/CREDITS.md" }, "Mammal credits"), ". Mammal plates are 1800s plates by John Gould (The Mammals of Australia) and others, cut in the same way."),
    el("p", {}, "Map data © ", el("a", { href: "https://www.openstreetmap.org/copyright" }, "OpenStreetMap contributors"),
      ", drawn with ", el("a", { href: "https://protomaps.com" }, "Protomaps"), " and MapLibre. Relief from ",
      el("a", { href: "https://mapterhorn.com/attribution" }, "Mapterhorn"),
      ", built from open elevation data including Geoscience Australia (CC BY 4.0), GeoBasis-DE/LVGL-SL (Saarland) and LGL Baden-Württemberg (dl-de/by-2-0). ",
      "Weather at the time of each session from ", el("a", { href: "https://open-meteo.com" }, "Open-Meteo.com"), " (ERA5 reanalysis, CC BY 4.0). ",
      "Fonts: Inter and Fraunces (SIL Open Font License)."),
    el("p", {}, "GoatCounter measures visits, playback starts and listening duration in ranges for each recording session."),
    el("p", {}, "The sign-in and comment forms are checked for bots by Cloudflare Turnstile, which loads from Cloudflare only when one of those forms is shown."),
    el("p", {}, "Recordings by Tom Armstrong. All rights reserved."),
    el("p", {}, el("a", { href: "impressum.html" }, "Impressum (legal notice)"))));
}

async function boot() {
  startAnalytics();
  mountAccountMenu(render);
  player.mount(document.getElementById("player"));
  mountNowPlaying(player);
  offerInstall(player); // phones: once, after a minute of listening or into a later visit
  window.addEventListener("hashchange", render);
  // New colours: CSS repaints the page; maps take theirs when drawn, so a
  // screen with a map draws it again (retheme), leaving the rest as it is.
  onThemeChange(() => {
    if (state.current && state.current.retheme) state.current.retheme();
  });
  // Across the phone width: the pages built differently on phones are drawn
  // again, in place (the others only restyle).
  window.matchMedia(PHONE_MEDIA).addEventListener("change", () => {
    const name = parseRoute().name;
    const atlasScreen = !["site", "about", "species", "check", "library", "admin"].includes(name);
    if (state.model && (atlasScreen || name === "site" || name === "species")) render({ redraw: true });
  });
  try {
    state.model = await loadModel();
  } catch (err) {
    document.getElementById("main").append(el("section", { class: "page" },
      el("h1", {}, "The atlas could not be loaded"),
      el("p", { class: "muted" }, String(err && err.message ? err.message : err))));
    return;
  }
  // Links shared from the old site (?segment=<id>) open that hour on its place page.
  const legacy = new URLSearchParams(location.search).get("segment");
  if (legacy && state.model.segmentsById.has(legacy)) {
    const seg = state.model.segmentsById.get(legacy);
    history.replaceState(null, "", `${location.pathname}#/site/${encodeURIComponent(seg.site.id)}?at=${encodeURIComponent(legacy)}`);
  }
  // a place to start listening, until something has played: a different one each visit
  const places = state.model.publishedSites.filter((s) => placeSuggestion(s));
  state.featured = places.length ? placeSuggestion(places[Math.floor(Math.random() * places.length)]) : null;
  render();
}

boot();
