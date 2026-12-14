// The atlas: the map, and beside it the places as an accordion
// (country › state › area › site). Opening a section flies the map to it,
// closing it zooms back out a level. Clicking a place shows a small card.
// The places are a layer of the map, so their labels make room for each other.
//
// Phones show one thing at a time: the map, full screen, or the places as a
// list (a page of its own over the map), with a button at the bottom to switch.
// The list has the places under their areas' names, each opening its page.
//
// Above the places, a search for a bird or frog: picking one replaces the
// accordion with the places and sessions it was heard in (?species= in the
// address), dims the other places and rings each place by how many of its
// hours had the species.

import { el, append, plural, fmtInt, humanize, fmtDay, fmtClock, info, svg, isPhone } from "./util.js";
import { LngLatBounds, Marker, NavigationControl, ScaleControl } from "../vendor/maplibre-gl.mjs";
import { createMap, tokens, mix, FONTS } from "./map.js";
import { quickListen, speciesPlaces, findSpecies, callingHours, mostlyWhen, MIN_CALLS } from "./data.js";
import { hasSupport, supportLink } from "./support.js";
import { createSpeciesSearch, lensCard, whenStrip } from "./search.js";
import { placeSuggestion } from "./player.js";
import { speciesThumb } from "./species.js";

// An area's pill gives way to its places as soon as they have room on screen: once
// the group is spread wider than its places would need, packed this far apart
// (a dot is 20 px across). Two places split at about 37 px apart.
const DOT_SPACING_PX = 26;
const ICON_PLAY = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 4.5v15l12-7.5z"/></svg>';
const ICON_PAUSE = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 4h4.5v16H6zM13.5 4H18v16h-4.5z"/></svg>';
const ICON_LIST = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6.5h11M9 12h11M9 17.5h11M4.5 6.5h.01M4.5 12h.01M4.5 17.5h.01"/></svg>';
const ICON_MAP = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 6.5l6-2.5 6 2.5 6-2.5v13.5l-6 2.5-6-2.5-6 2.5zM9 4v13.5M15 6.5V20"/></svg>';
const PLACE_LAYERS = ["places-label", "places-dot", "places-ring"];

export function render(main, model, params, ctx) {
  const phone = isPhone();
  const index = el("nav", { class: "atlas-index", "aria-label": "Places" });
  const mapEl = el("div", { class: "atlas-map", "aria-label": "Map of recording places" });
  const card = el("div", { class: "site-card", hidden: true });
  // Phones: the card sits at the bottom of the map. Wide screens: it opens in
  // the sidebar in place of the list, and "← All places" brings the list back.
  const mapWrap = el("div", { class: "atlas-mapwrap" }, mapEl, phone ? card : null);
  const atlasEl = el("section", { class: "atlas" }, index, mapWrap);
  main.append(atlasEl);
  // Phones: the map or the list, and the button between them. A species picked
  // shows as a chip on the map (its name opens the list, × clears it).
  let mode = phone && (params && params.focus ? "map" : ctx.state.atlasMode) === "list" ? "list" : "map";
  const switcher = el("button", { class: "atlas-toggle", type: "button", onclick: () => setMode(mode === "map" ? "list" : "map") });
  const chipName = el("button", { class: "atlas-chip-name", type: "button", onclick: () => setMode("list") });
  const chip = el("div", { class: "atlas-chip", hidden: true }, chipName,
    el("button", { class: "atlas-chip-clear", type: "button", "aria-label": "Show all places again", onclick: () => pick(null) }, "×"));
  if (phone) atlasEl.append(chip, switcher);
  // how much of the map's bottom the card, or else the button, covers (phones)
  const covered = () => (phone ? (card.hidden ? 64 : card.offsetHeight + 8) : 0);

  const map = createMap(mapEl);
  map.addControl(new NavigationControl({ showCompass: false }), "top-left");
  map.addControl(new ScaleControl({ unit: "metric" }), "bottom-left");

  const boundsOf = (sites) => sites.reduce((b, s) => b.extend([s.longitude, s.latitude]), new LngLatBounds());
  const allBounds = boundsOf(model.publishedSites);
  // Names sit to the right of the dots, so leave room on that side for the
  // longest one, or the easternmost place loses its name at the map's edge.
  const longestName = Math.max(0, ...model.publishedSites.map((s) => (s.site_name || "").length));
  const framing = (base) => {
    const width = mapEl.clientWidth || 600;
    const height = mapEl.clientHeight || 400;
    const right = Math.min(base + 16 + longestName * 7.5, width * 0.45); // 12.5 px Inter: about 7.5 px a letter
    const bottom = Math.min(base + covered(), height * 0.6); // above the card or the List button on phones
    // room on the left too, for the zoom buttons and a name set above or below
    // a dot (labels give way to each other and to the dots)
    const left = Math.min(base + 50, width * 0.2);
    return { top: base, bottom, left, right: Math.max(base, right) };
  };
  const fly = (bounds, duration = 800) => {
    if (bounds.isEmpty()) return;
    const sw = bounds.getSouthWest();
    const ne = bounds.getNorthEast();
    if (sw.lng === ne.lng && sw.lat === ne.lat) map.flyTo({ center: bounds.getCenter(), zoom: 10, duration });
    else map.fitBounds(bounds, { padding: framing(60), maxZoom: 11, duration });
  };
  let picked = (params && params.species && model.speciesByKey.get(params.species)) || null; // the species searched for

  // ---- the places layer ------------------------------------------------------
  let ready = false;
  let selected = null;
  let hovered = null;
  const setState = (id, state) => { if (ready && id) map.setFeatureState({ source: "places", id }, state); };
  const select = (id) => {
    setState(selected, { selected: false });
    selected = id;
    setState(selected, { selected: true });
    updatePills(); // the place picked is never hidden under its area's pill
  };

  // ---- the card ------------------------------------------------------------
  const rowsBySite = new Map();
  let cardSite = null;
  let cardPlay = null; // { button, site } for the card's play button, if it has one
  const playingHere = (site) => ctx.player.isPlaying && ctx.player.segment && ctx.player.segment.site === site;
  const showCardPlay = () => {
    if (!cardPlay) return;
    const on = playingHere(cardPlay.site);
    cardPlay.button.innerHTML = on ? ICON_PAUSE : ICON_PLAY;
    cardPlay.button.setAttribute("aria-label", on ? "Pause" : `Listen: ${cardPlay.label}`);
  };
  // one tap to hear a place: its featured hour, or its liveliest dawn from before sunrise
  const listenRow = (site) => {
    const quick = quickListen(site);
    if (!quick) return null;
    const label = quick.kind === "dawn" ? "Dawn chorus" : humanize(quick.seg.period) || "Listen";
    const button = el("button", { class: "card-play", type: "button", onclick: () => {
      if (playingHere(site)) ctx.player.pause();
      else if (ctx.player.segment && ctx.player.segment.site === site) ctx.player.play(); // paused here: carry on
      else ctx.player.load(quick.seg, { autoplay: true, at: quick.at });
    } });
    cardPlay = { button, site, label };
    showCardPlay();
    return el("div", { class: "card-listen" }, button,
      el("div", { class: "card-listen-text" }, el("b", {}, label), el("span", {}, `${fmtDay(quick.moment, { weekday: false })}, from ${fmtClock(quick.moment)}`)));
  };
  const openCard = (site) => {
    card.innerHTML = "";
    cardPlay = null;
    cardSite = site;
    const facts = [humanize(site.habitat), humanize(site.biome), site.elevation_m ? `${site.elevation_m} m` : ""].filter(Boolean).join(" · ");
    const heard = site.species.length ? ` · ${plural(site.species.length, "species")}` : "";
    // the species searched for, here (not where only its area may be named)
    const here = picked && site.heard.get(picked);
    const listed = here && here.counts && !here.areaOnly;
    const openHref = `#/site/${encodeURIComponent(site.id)}${listed ? `?species=${encodeURIComponent(picked.key)}` : ""}`;
    // the most heard birds here, and the most heard frog, each opening the place on it
    const plates = [...site.birds.slice(0, 4), ...site.frogs.slice(0, 1)].map((s) => {
      const sp = model.speciesByName.get(s.name);
      return sp && site.heard.has(sp) ? el("li", {}, el("a", {
        href: `#/site/${encodeURIComponent(site.id)}?species=${encodeURIComponent(sp.key)}`, title: s.name, "aria-label": `${s.name} at ${site.site_name}`,
      }, speciesThumb(s))) : null;
    }).filter(Boolean);
    append(card, [
      phone ? el("button", { class: "site-card-close", type: "button", "aria-label": "Close", onclick: closeCard }, "×")
        : el("button", { class: "site-card-back", type: "button", onclick: closeCard }, picked ? `← ${picked.name}` : "← All places"),
      el("p", { class: "eyebrow" }, [site.locality, site.area || site.state].filter(Boolean).join(" · ")),
      el("h2", {}, site.site_name),
      facts ? el("p", { class: "muted card-facts" }, facts) : null,
      el("p", { class: "muted" }, `${plural(site.sessions.length, "session")} · ${plural(site.hours, "hour")}${heard}`),
      listed ? el("p", { class: "card-species" }, el("b", {}, picked.name), ` here: ${plural(here.calls, "call")} in ${here.hours} of ${plural(site.hours, "hour")}`) : null,
      site.description ? el("p", { class: "card-desc" }, site.description) : null,
      hasSupport(site) ? el("p", { class: "card-desc card-support" }, supportLink(site, `Support ${site.support.name}`)) : null,
      site.public_location_precision !== "exact" ? el("p", { class: "note card-desc" }, "Shown at an approximate location.") : null,
      !phone && plates.length ? el("div", { class: "card-plates" }, el("p", { class: "eyebrow" }, "Most heard"), el("ul", {}, plates)) : null,
      el("div", { class: "card-foot" }, listenRow(site), el("a", { class: "card-open", href: openHref }, "Open place →")),
    ]);
    card.hidden = false;
    if (!phone) {
      index.classList.add("place-open");
      index.scrollTop = 0;
    }
    select(site.id);
    for (const [id, row] of rowsBySite) row.classList.toggle("selected", id === site.id);
    for (const b of lensEl.querySelectorAll(".lens-place-name")) b.classList.toggle("selected", b.dataset.site === site.id);
    ctx.state.atlasSelected = site.id;
    ctx.suggest(placeSuggestion(site)); // the idle bar offers the place picked
    showChrome();
  };
  function closeCard() {
    card.hidden = true;
    index.classList.remove("place-open");
    cardSite = null;
    select(null);
    for (const row of rowsBySite.values()) row.classList.remove("selected");
    for (const b of lensEl.querySelectorAll(".lens-place-name")) b.classList.remove("selected");
    ctx.state.atlasSelected = null;
    ctx.suggest(null);
    showChrome();
  }

  // phones: the map or the list
  function setMode(next) {
    if (next === "list") closeCard();
    mode = next;
    ctx.state.atlasMode = next;
    showChrome();
    if (next === "list") index.scrollTop = 0;
  }
  function showChrome() {
    if (!phone) return;
    atlasEl.dataset.mode = mode;
    const toMap = mode === "list";
    switcher.innerHTML = toMap ? ICON_MAP : ICON_LIST;
    switcher.append(toMap ? "Map" : "List");
    switcher.setAttribute("aria-label", toMap ? "Show the map" : "Show the places as a list");
    switcher.hidden = mode === "map" && !card.hidden; // the card has its own ×
    chip.hidden = !(mode === "map" && picked && card.hidden);
    if (picked) chipName.textContent = picked.name;
  }

  // ---- the species search ----------------------------------------------------
  // A place is listed for a species once it has MIN_CALLS calls there (or one
  // checked by ear). For a species on a sensitive list, only the areas are named.
  const findWrap = el("div", { class: "atlas-find" });
  const lensEl = el("div", { class: "lens-results", hidden: true });
  const accEl = el("div", { class: "acc" });
  if (phone) {
    const hours = model.publishedSites.reduce((n, site) => n + site.hours, 0);
    index.append(
      el("header", { class: "atlas-list-head" }, el("h1", {}, "Places"),
        el("p", { class: "muted" }, `${plural(model.publishedSites.length, "place")} · ${plural(hours, "hour")}`)),
      findWrap, lensEl, accEl);
    // the name of the site, on the map where the top bar would be (it opens About)
    const brand = document.querySelector(".topbar .wordmark")?.cloneNode(true);
    if (brand) {
      brand.className = "atlas-brand";
      brand.href = "#/about";
      brand.setAttribute("aria-label", "About Soundscape Atlas");
      mapWrap.append(brand);
    }
  } else {
    index.append(findWrap, card, lensEl, accEl);
  }
  const searchable = model.species.filter((sp) => speciesPlaces(sp).length > 0);
  const sessionsIn = (places) => places.reduce((n, p) => n + p.sessions.length, 0);
  if (searchable.length) {
    const search = createSpeciesSearch({
      id: "atlas-find",
      label: "Find a bird or frog",
      source: (text) => ({
        items: findSpecies(searchable, text)
          .map((x) => ({ ...x, places: speciesPlaces(x.sp) }))
          .sort((a, b) => a.score - b.score || b.places.length - a.places.length || a.sp.name.localeCompare(b.sp.name))
          .map((x) => ({
            sp: x.sp,
            meta: x.places.every((p) => p.areaOnly) ? plural(sessionsIn(x.places), "session") : `${plural(x.places.length, "place")} · ${plural(sessionsIn(x.places), "session")}`,
          })),
        empty: "Not heard in the recordings published so far.",
      }),
      onPick: (sp) => pick(sp),
    });
    findWrap.append(search.el);
  }

  function pick(sp) {
    picked = sp;
    ctx.replace(sp ? `#/?species=${encodeURIComponent(sp.key)}` : "#/");
    renderLens();
    applyLens();
    showChrome();
    if (cardSite) {
      if (phone) openCard(cardSite); // phones: the card stays over the map, now with the species
      else closeCard(); // wide screens: the sidebar shows where the species was heard
    }
    if (!sp) return;
    index.scrollTop = 0;
    const around = lensSites(sp);
    if (around.length) fly(boundsOf(around));
  }
  // Where a species on a sensitive list may be named: its area if the area has more
  // than one published place, else its state, else its country; a region holding
  // a single place would name the place. null: too few places to name anything.
  function safeRegion(site) {
    const pub = model.publishedSites;
    const inArea = site.area ? pub.filter((s) => s.country === site.country && s.state === site.state && s.area === site.area) : [];
    if (inArea.length > 1) return { name: site.area, sites: inArea };
    const inState = pub.filter((s) => s.country === site.country && s.state === site.state);
    if (inState.length > 1) return { name: site.state, sites: inState };
    const inCountry = pub.filter((s) => s.country === site.country);
    return inCountry.length > 1 ? { name: site.country, sites: inCountry } : null;
  }

  // the places to show the map around: where the species is listed, or else its regions
  function lensSites(sp) {
    const places = speciesPlaces(sp);
    const shown = places.filter((p) => !p.areaOnly).map((p) => p.site);
    if (shown.length) return shown;
    const around = new Set();
    for (const p of places) for (const s of safeRegion(p.site)?.sites || []) around.add(s);
    return [...around];
  }

  // places grouped as in the accordion: an area, or a state for places without one
  function byArea(places) {
    const groups = [];
    for (const country of model.tree) {
      for (const state of country.children) {
        const inState = places.filter((p) => p.site.country === country.name && p.site.state === state.name);
        const direct = inState.filter((p) => !p.site.area);
        if (direct.length) groups.push({ name: state.name, places: direct });
        for (const area of state.children) {
          const inArea = inState.filter((p) => p.site.area === area.name);
          if (inArea.length) groups.push({ name: area.name, places: inArea });
        }
      }
    }
    return groups;
  }

  function nightsOf(session) {
    const out = [];
    session.sky.forEach((ev, i) => {
      if (!ev.set) return;
      const rise = session.sky.slice(i + 1).find((x) => !x.set);
      const a = Math.max(session.start, ev.t);
      const b = Math.min(session.end, rise ? rise.t : session.end);
      if (b > a) out.push([a, b]);
    });
    return out;
  }
  // the session from start to end, night shaded, with a mark where the species called
  function sessionStrip(e) {
    const s = e.session;
    const span = s.end - s.start;
    const X = (t) => ((t - s.start) / span) * 300;
    const strip = svg("svg", { class: "lens-strip", viewBox: "0 0 300 8", preserveAspectRatio: "none", "aria-hidden": "true" });
    strip.append(svg("rect", { class: "bg", x: "0", y: "0", width: "300", height: "8" }));
    for (const [a, b] of nightsOf(s)) strip.append(svg("rect", { class: "night", x: X(a).toFixed(2), y: "0", width: (X(b) - X(a)).toFixed(2), height: "8" }));
    for (const [a, b] of e.marks) strip.append(svg("rect", { class: "mark", x: X(a).toFixed(2), y: "0", width: Math.max(1.2, X(b) - X(a)).toFixed(2), height: "8" }));
    return strip;
  }

  function sessionRow(site, e) {
    const day = fmtDay(e.session.start, { weekday: false });
    const href = `#/site/${encodeURIComponent(site.id)}?species=${encodeURIComponent(picked.key)}&at=${encodeURIComponent(e.best.seg.segment_id)}`;
    return el("li", { class: "lens-session" },
      el("a", { class: "lens-open", href, "aria-label": `${day}: ${plural(e.calls, "call")} in ${plural(e.hours, "hour")}. Open this session` },
        el("span", { class: "lens-line" }, el("span", {}, day), el("span", {}, `${plural(e.calls, "call")} · ${e.hours} h`)),
        sessionStrip(e)),
      e.best.seg.public_url ? el("button", {
        class: "lens-play", type: "button", html: ICON_PLAY,
        "aria-label": `Play the clearest call on ${day}, at ${fmtClock(e.best.t)}`,
        onclick: () => ctx.player.load(e.best.seg, { autoplay: true, at: Math.max(0, e.best.sec - 3) }),
      }) : null);
  }

  function placeBlock(p) {
    const site = p.site;
    const without = site.sessions.length - p.sessions.length;
    return el("div", { class: "lens-place" },
      el("div", { class: "lens-place-head" },
        el("button", { class: `lens-place-name${cardSite === site ? " selected" : ""}`, type: "button", "data-site": site.id, onclick: () => {
          if (phone) setMode("map");
          map.flyTo({ center: [site.longitude, site.latitude], zoom: Math.max(map.getZoom(), 10), duration: 800 });
          openCard(site);
        } }, site.site_name),
        el("small", {}, `${plural(p.calls, "call")} · ${p.hours} of ${site.hours} h`)),
      el("ul", { class: "lens-sessions" }, p.sessions.map((e) => sessionRow(site, e))),
      without > 0 ? el("p", { class: "lens-note" }, `Not heard in ${plural(without, "other session")} here.`) : null);
  }

  function renderLens() {
    accEl.hidden = Boolean(picked);
    lensEl.hidden = !picked;
    lensEl.innerHTML = "";
    if (!picked) return;
    const places = speciesPlaces(picked);
    const shown = places.filter((p) => !p.areaOnly);
    const hidden = places.filter((p) => p.areaOnly);
    const counts = callingHours(places.flatMap((p) => p.sessions));
    const when = mostlyWhen(counts);
    const help = info("the species search",
      el("p", {}, `A place is listed when BirdNET found at least ${MIN_CALLS} calls of the species there, or one was checked by ear. BirdNET names species automatically and can be wrong.`),
      el("p", {}, "The ring around a place on the map shows how many of its published hours had the species. Each session's strip runs from its start to its end, with night shaded and a mark wherever the species called; ▶ plays its clearest call."),
      el("p", {}, "Species on a sensitive-species list (kept by the NSW and Queensland governments and by BirdLife Australia) are left out wherever a place is mapped more precisely than the list allows; elsewhere only the wider region is named, to protect their nests and roosts."));
    const summary = shown.length ? `Heard at ${plural(shown.length, "place")}, in ${plural(sessionsIn(shown), "session")}`
      : hidden.length ? `Heard in ${plural(sessionsIn(hidden), "session")}`
      : "Not heard often enough at any place to list it.";
    lensEl.append(lensCard(picked, {
      onClear: () => pick(null),
      children: [
        el("p", { class: "lens-text" }, summary, when ? ` · ${when}` : "", " ", help.button),
        help.panel,
        when ? whenStrip(counts, `When it called, by hour of the day: ${when}`) : null,
      ],
    }));
    for (const group of byArea(shown)) lensEl.append(el("section", { class: "lens-area" }, el("h3", {}, group.name), group.places.map(placeBlock)));
    if (hidden.length) {
      const regions = new Map(); // region name ("" when none may be named) -> sessions
      for (const p of hidden) {
        const name = safeRegion(p.site)?.name || "";
        regions.set(name, (regions.get(name) || 0) + p.sessions.length);
      }
      lensEl.append(el("section", { class: "lens-protected" },
        el("p", {}, "This species is on a sensitive-species list, so the places where it was heard are not shown, only the wider region."),
        el("ul", {}, [...regions].map(([name, n]) => el("li", {}, name ? el("b", {}, name) : "A region not named", ` · ${plural(n, "session")}`)))));
    }
  }

  // the map's side of it: dim the places without the species, ring the others
  function applyLens() {
    const lit = new Map();
    if (picked) for (const p of speciesPlaces(picked)) if (!p.areaOnly) lit.set(p.site.id, p.hours / Math.max(1, p.site.hours));
    for (const entry of entries) entry.pill.getElement().classList.toggle("dim", Boolean(picked) && !entry.group.sites.some((s) => lit.has(s.id)));
    for (const site of model.publishedSites) setState(site.id, { dim: Boolean(picked) && !lit.has(site.id), lit: lit.has(site.id), share: lit.get(site.id) || 0 });
  }

  // ---- the accordion -------------------------------------------------------
  // At first the countries are open, and below them every level that has only
  // one entry (one state, one area), so the places show without extra taps.
  const firstOpen = () => {
    const keys = new Set();
    const descend = (node, key) => {
      keys.add(key);
      const only = node.children && node.children.length === 1 && !(node.direct && node.direct.length) ? node.children[0] : null;
      if (only) descend(only, `${key}/${only.kind[0]}:${only.name}`);
    };
    for (const country of model.tree) descend(country, `c:${country.name}`);
    return keys;
  };
  const open = ctx.state.atlasOpen || (ctx.state.atlasOpen = firstOpen());
  const sectionEls = new Map(); // key -> { node, wrap, button, parentKey }

  // A place: its name over what it is and how much there is, and ▶ for its best
  // moment (the one its card plays) without opening anything.
  const rowPlays = new Map(); // site -> its ▶ button
  const showRowPlays = () => {
    for (const [site, button] of rowPlays) {
      const on = playingHere(site);
      button.innerHTML = on ? ICON_PAUSE : ICON_PLAY;
      button.setAttribute("aria-label", on ? `Pause ${site.site_name}` : button.dataset.label);
    }
  };
  const playButton = (site) => {
    const quick = placeSuggestion(site);
    if (!quick) return null;
    const button = el("button", {
      class: "acc-play", type: "button", title: quick.text, "data-label": `Listen: ${site.site_name}, ${quick.text}`,
      onclick: () => {
        if (playingHere(site)) ctx.player.pause();
        else if (ctx.player.segment && ctx.player.segment.site === site) ctx.player.play(); // paused here: carry on
        else ctx.player.load(quick.seg, { autoplay: true, at: quick.at });
      },
    });
    rowPlays.set(site, button);
    return button;
  };
  const siteFacts = (site) => [humanize(site.habitat), plural(site.sessions.length, "session"), `${fmtInt(site.hours)}\u00a0h`].filter(Boolean).join(" · ");
  const siteRow = (site) => {
    const facts = siteFacts(site);
    const row = el("button", { class: "acc-site", type: "button", onclick: () => {
      openCard(site);
      map.flyTo({ center: [site.longitude, site.latitude], zoom: Math.max(map.getZoom(), 10), duration: 800, offset: [0, -covered() / 2] });
    } }, el("span", { class: "acc-site-name" }, site.site_name), el("small", {}, facts));
    rowsBySite.set(site.id, row);
    return el("li", { class: "acc-site-item" }, row, playButton(site));
  };
  // Phones: every place under its area's name (no levels to open), with the
  // plate of its most-heard species; a place opens its page, ▶ plays its best moment.
  const phoneList = () => byArea(model.publishedSites.map((site) => ({ site }))).map((group) => {
    const sites = group.places.map((p) => p.site);
    const where = sites[0].area && group.name === sites[0].area ? sites[0].state : sites[0].country;
    return el("section", { class: "place-group" },
      el("h2", {}, group.name),
      el("p", { class: "muted" }, [where, plural(sites.length, "place"), `${fmtInt(sites.reduce((n, s) => n + s.hours, 0))} h`].filter(Boolean).join(" · ")),
      el("ul", { class: "place-list" }, sites.map((site) => {
        const plate = site.species.find((s) => s.image);
        return el("li", { class: "place-item" },
          el("a", { class: "place-link", href: `#/site/${encodeURIComponent(site.id)}` },
            el("span", { class: "place-plate", "aria-hidden": "true" }, plate ? el("img", { src: plate.image, alt: "" }) : null),
            el("span", { class: "place-text" }, el("b", {}, site.site_name), el("small", {}, siteFacts(site)))),
          playButton(site));
      })));
  });
  // One country holding a single chain of levels (one state, one area) says
  // nothing a heading can't: the chain becomes one heading over the places,
  // and the accordion comes back as soon as there is a choice to make.
  const flatHead = (path) => {
    const top = path[path.length - 1];
    const above = path.slice(0, -1).reverse().map((n) => n.name);
    return el("button", { class: "acc-flat-head", type: "button", title: "Show them all on the map", onclick: () => {
      closeCard();
      fly(boundsOf(top.sites));
    } },
      el("span", { class: "acc-flat-name" }, top.name),
      el("small", {}, [above.join(", "), `${plural(top.sites.length, "place")} · ${fmtInt(top.hours)} h`].filter(Boolean).join(" · ")));
  };
  const DEPTH = { country: 0, state: 1, area: 2 };

  const section = (node, key, parentKey, depth) => {
    const body = el("div", { class: "acc-body" });
    const isOpen = open.has(key);
    const button = el("button", {
      class: `acc-head depth-${depth}`,
      type: "button",
      "aria-expanded": String(isOpen),
      onclick: () => toggle(key),
    },
      el("span", { class: "acc-chevron", "aria-hidden": "true" }),
      el("span", { class: "acc-name" }, node.name),
      el("small", {}, `${plural(node.sites.length, "place")} · ${fmtInt(node.hours)} h`));
    const wrap = el("div", { class: `acc-section depth-${depth}${isOpen ? " open" : ""}` }, button, body);
    if (node.children && node.children.length) {
      for (const child of node.children) body.append(section(child, `${key}/${child.kind[0]}:${child.name}`, key, depth + 1));
    }
    const leaves = node.kind === "area" ? node.sites : node.direct || [];
    if (leaves.length) body.append(el("ul", { class: "acc-sites" }, leaves.map(siteRow)));
    body.hidden = !isOpen;
    sectionEls.set(key, { node, wrap, button, body, parentKey });
    return wrap;
  };

  function setOpen(key, value) {
    const s = sectionEls.get(key);
    if (!s) return;
    if (value) open.add(key);
    else open.delete(key);
    s.wrap.classList.toggle("open", value);
    s.button.setAttribute("aria-expanded", String(value));
    s.body.hidden = !value;
  }
  function toggle(key) {
    const s = sectionEls.get(key);
    const opening = !open.has(key);
    setOpen(key, opening);
    if (opening) fly(boundsOf(s.node.sites));
    else {
      // close everything below it too, and step the map back out a level
      for (const k of [...open]) if (k.startsWith(`${key}/`)) setOpen(k, false);
      const parent = s.parentKey && sectionEls.get(s.parentKey);
      fly(parent ? boundsOf(parent.node.sites) : allBounds);
    }
  }
  // open the sections above a place, e.g. when it is clicked on the map
  function reveal(site) {
    for (const [key, s] of sectionEls) if (s.node.sites.includes(site) && !open.has(key)) setOpen(key, true);
    const row = picked ? lensEl.querySelector(`.lens-place-name[data-site="${CSS.escape(site.id)}"]`) : rowsBySite.get(site.id);
    row?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }

  if (phone) {
    accEl.append(...phoneList());
  } else if (model.tree.length === 1) {
    let node = model.tree[0];
    let key = `c:${node.name}`;
    const path = [node];
    while (node.children && node.children.length === 1 && !(node.direct && node.direct.length)) {
      node = node.children[0];
      key = `${key}/${node.kind[0]}:${node.name}`;
      path.push(node);
    }
    accEl.append(flatHead(path));
    for (const child of node.children || []) accEl.append(section(child, `${key}/${child.kind[0]}:${child.name}`, null, DEPTH[child.kind]));
    const leaves = node.kind === "area" ? node.sites : node.direct || [];
    if (leaves.length) accEl.append(el("ul", { class: "acc-sites acc-flat" }, leaves.map(siteRow)));
  } else {
    for (const country of model.tree) accEl.append(section(country, `c:${country.name}`, null, 0));
  }
  if (!model.tree.length) {
    accEl.append(el("p", { class: "atlas-empty" }, "No recordings are published yet. The first places will appear here soon."));
  }

  // ---- one pill per area (or state), or the places themselves ----------------
  const groups = new Map();
  for (const site of model.publishedSites) {
    const key = `${site.country}|${site.state}|${site.area}`;
    if (!groups.has(key)) groups.set(key, { name: site.area || site.state, sites: [] });
    groups.get(key).sites.push(site);
  }
  const entries = [];
  for (const group of groups.values()) {
    const bounds = boundsOf(group.sites);
    const hours = group.sites.reduce((n, s) => n + s.hours, 0);
    const pillEl = el("div", { class: "region-marker" },
      el("span", { class: "region-pill" }, el("b", {}, group.name), el("small", {}, `${plural(group.sites.length, "place")} · ${fmtInt(hours)} h`)));
    pillEl.addEventListener("click", () => {
      reveal(group.sites[0]);
      fly(bounds);
    });
    entries.push({ group, pill: new Marker({ element: pillEl, anchor: "center" }).setLngLat(bounds.getCenter()), collapsed: null });
  }
  const placesData = () => ({
    type: "FeatureCollection",
    features: entries.filter((e) => !e.collapsed).flatMap((e) => e.group.sites.map((site) => ({
      type: "Feature",
      geometry: { type: "Point", coordinates: [site.longitude, site.latitude] },
      properties: { id: site.id, name: site.site_name, approx: site.public_location_precision !== "exact" },
    }))),
  });
  function updatePills() {
    let changed = false;
    for (const entry of entries) {
      let collapse = false;
      const sites = entry.group.sites;
      if (sites.length > 1 && !sites.some((s) => s.id === selected)) {
        const px = sites.map((s) => map.project([s.longitude, s.latitude]));
        const cx = px.reduce((n, p) => n + p.x, 0) / px.length;
        const cy = px.reduce((n, p) => n + p.y, 0) / px.length;
        const spread = Math.max(...px.map((p) => Math.hypot(p.x - cx, p.y - cy)));
        collapse = spread < (DOT_SPACING_PX * Math.sqrt(sites.length)) / 2;
      }
      if (entry.collapsed === collapse) continue;
      entry.collapsed = collapse;
      changed = true;
      if (collapse) entry.pill.addTo(map);
      else entry.pill.remove();
    }
    if (changed && ready) {
      map.getSource("places").setData(placesData());
      applyLens();
      setState(selected, { selected: true }); // mark the picked place among the places just shown
    }
  }

  map.on("load", () => {
    const t = tokens();
    const hot = ["any", ["boolean", ["feature-state", "selected"], false], ["boolean", ["feature-state", "hover"], false]];
    // with a species searched for: places without it are dimmed, places with it ringed
    const dim = ["boolean", ["feature-state", "dim"], false];
    const lit = ["boolean", ["feature-state", "lit"], false];
    map.addSource("places", { type: "geojson", data: placesData(), promoteId: "id" });
    map.addLayer({ id: "places-share", type: "circle", source: "places", paint: {
      "circle-radius": ["+", 11, ["*", 22, ["sqrt", ["number", ["feature-state", "share"], 0]]]],
      "circle-color": t.ochre, "circle-opacity": ["case", lit, 0.22, 0],
      "circle-stroke-width": 1.2, "circle-stroke-color": t["ochre-deep"], "circle-stroke-opacity": ["case", lit, 0.8, 0],
    } });
    // An ink edge, then the dot with a paper rim; approximate places are an open ochre ring.
    // The place picked turns deep ochre inside a soft ochre disc, and its name is marked
    // as with a highlighter (ochre, like every selection on the site; the text stays ink).
    const sel = ["boolean", ["feature-state", "selected"], false];
    const hover = ["boolean", ["feature-state", "hover"], false];
    map.addLayer({ id: "places-ring", type: "circle", source: "places", paint: {
      "circle-radius": ["case", sel, 15, 10],
      "circle-color": ["case", sel, t.ochre, t.ink],
      "circle-opacity": ["case", sel, 0.3, ["any", ["get", "approx"], dim], 0, 1],
    } });
    map.addLayer({ id: "places-dot", type: "circle", source: "places", paint: {
      "circle-radius": ["case", sel, ["case", ["get", "approx"], 8.5, 7.5], dim, 4.5, ["get", "approx"], 8, 6.5],
      "circle-color": ["case", ["get", "approx"], "rgba(0, 0, 0, 0)", sel, t["ochre-deep"], dim, t.paper, t.ochre],
      "circle-stroke-width": ["case", sel, 2.5, dim, 1.3, ["get", "approx"], 2, 2.5],
      "circle-stroke-color": ["case", ["all", sel, ["get", "approx"]], t["ochre-deep"], sel, t.paper, dim, t["ink-3"], ["get", "approx"], t.ochre, t.paper],
    } });
    map.addLayer({ id: "places-label", type: "symbol", source: "places", layout: {
      "text-field": ["get", "name"], "text-font": [FONTS.bold], "text-size": 12.5,
      "text-variable-anchor-offset": ["left", [1.15, 0], "bottom", [0, -1.3], "top", [0, 1.3], "right", [-1.15, 0]], "text-justify": "auto",
    }, paint: {
      "text-color": t.ink,
      "text-halo-color": ["case", sel, mix(t.ochre, t.paper, 0.5), hover, mix(t.ochre, t.paper, 0.25), t.paper],
      "text-halo-width": ["case", hot, 3, 1.6],
      "text-halo-blur": ["case", hot, 0.5, 0],
      "text-opacity": ["case", hot, 1, dim, 0.5, 1],
    } });
    // The dots are circles, which labels do not avoid: an invisible icon over each
    // dot, in a layer above the labels (placed first), keeps every name, ours and
    // the base map's, off the other places' dots. A name that would cover one
    // moves above or below the dot, or else to its left (text-variable-anchor:
    // the map is framed with room for names on the right, so left comes last).
    if (!map.hasImage("place-keepout")) map.addImage("place-keepout", { width: 22, height: 22, data: new Uint8Array(22 * 22 * 4) });
    map.addLayer({ id: "places-keepout", type: "symbol", source: "places", layout: {
      "icon-image": "place-keepout", "icon-allow-overlap": true, "icon-ignore-placement": false, "icon-padding": 0,
    } });
    ready = true;
    setState(selected, { selected: true });
    updatePills();
    applyLens();
  });

  map.on("click", (event) => {
    if (event.originalEvent.target.closest?.(".region-marker")) return;
    const hit = ready && map.queryRenderedFeatures(event.point, { layers: PLACE_LAYERS })[0];
    const site = hit && model.sites.get(hit.properties.id);
    if (!site) return closeCard();
    reveal(site);
    openCard(site);
    if (phone) map.easeTo({ center: [site.longitude, site.latitude], offset: [0, -covered() / 2], duration: 500 });
  });
  map.on("mousemove", (event) => {
    const hit = ready && map.queryRenderedFeatures(event.point, { layers: PLACE_LAYERS })[0];
    const id = hit ? hit.properties.id : null;
    if (id === hovered) return;
    setState(hovered, { hover: false });
    hovered = id;
    setState(hovered, { hover: true });
    map.getCanvas().style.cursor = id ? "pointer" : "";
  });
  // leaving the map ends the hover, or the label would stay highlighted like a selection
  map.on("mouseout", () => {
    setState(hovered, { hover: false });
    hovered = null;
    map.getCanvas().style.cursor = "";
  });

  const saved = ctx.state.atlasView;
  if (saved) map.jumpTo(saved);
  else if (!allBounds.isEmpty()) map.fitBounds(allBounds, { padding: framing(50), duration: 0 });
  map.on("moveend", () => {
    ctx.state.atlasView = { center: map.getCenter().toArray(), zoom: map.getZoom() };
    updatePills();
  });

  // ---- the place that is playing breathes ------------------------------------
  const pulse = new Marker({ element: el("div", { class: "place-pulse", "aria-hidden": "true" }), anchor: "center" });
  let pulsing = null;
  const onPlayer = () => {
    showCardPlay();
    showRowPlays();
    const site = ctx.player.isPlaying && ctx.player.segment ? ctx.player.segment.site : null;
    if (site === pulsing) return;
    pulsing = site;
    if (site) pulse.setLngLat([site.longitude, site.latitude]).addTo(map);
    else pulse.remove();
  };
  ctx.player.addEventListener("state", onPlayer);
  onPlayer();
  showChrome();
  const onKey = (event) => {
    if (event.key !== "Escape" || !cardSite || event.defaultPrevented) return;
    if (event.target instanceof Element && event.target.closest("input, textarea, dialog[open], details[open]")) return;
    closeCard();
  };
  document.addEventListener("keydown", onKey);

  // A species in the address: show it, and the map around where it was heard.
  // That wins over the view kept from before (a species just chosen elsewhere),
  // but not when the page is only drawn again in place.
  const focusId = params && params.focus;
  if (picked) {
    renderLens();
    applyLens();
    if (!focusId && !ctx.redrawing) {
      const around = lensSites(picked);
      if (around.length) fly(boundsOf(around), 0);
    }
  }

  // The place card: the place asked for (?focus=, "← Atlas" on a place page),
  // else the one open before, unless a species is shown that wasn't heard there.
  const remembered = ctx.state.atlasSelected ? model.sites.get(ctx.state.atlasSelected) : null;
  const keep = remembered && (!picked || lensSites(picked).includes(remembered)) ? remembered : null;
  if (!keep) ctx.state.atlasSelected = null;
  const focus = focusId ? model.sites.get(focusId) : keep;
  if (focus) {
    reveal(focus);
    openCard(focus);
    // the place asked for in sight: the kept view if it shows it, else centred on it
    const p = map.project([focus.longitude, focus.latitude]);
    const inSight = p.x > 40 && p.x < mapEl.clientWidth - 40 && p.y > 40 && p.y < mapEl.clientHeight - covered() - 20;
    if (focusId && !ctx.redrawing && (!saved || !inSight)) {
      map.jumpTo({ center: [focus.longitude, focus.latitude], zoom: Math.max(10, saved ? saved.zoom : 0) });
      if (phone) map.easeTo({ center: [focus.longitude, focus.latitude], offset: [0, -covered() / 2], duration: 0 });
    }
  }

  return {
    // new colours: the map and its layers take theirs when drawn, so draw the
    // atlas again (its view, card and list or map are kept in ctx.state)
    retheme() {
      ctx.redraw();
    },
    destroy() {
      ctx.player.removeEventListener("state", onPlayer);
      document.removeEventListener("keydown", onKey);
      map.remove();
    },
  };
}
