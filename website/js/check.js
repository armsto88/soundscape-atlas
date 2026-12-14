// "Help check" (#/check, #/check?species=<key>): signed-in listeners hear short
// clips and say whether BirdNET named the species right. The clips come from
// api/checks.json (published audio only, BirdNET's scores left out on purpose);
// answers go to /api/checks/* (functions/api/checks). Now and then a clip Tom
// has checked comes up unannounced: after answering one, the listener sees his
// answer. See docs/website.md, Listener checks.

import { append, el, fmtClock, fmtDay, plural, slug } from "./util.js";
import { currentUser, libraryHref, requestApi } from "./library.js";
import { speciesThumb } from "./species.js";
import { player } from "./player.js";

const ROUND = 10;
const aOrAn = (name) => (/^[aeiou]/i.test(name) ? "an" : "a");
const WHATS = [["bird", "Another bird"], ["frog", "A frog"], ["insect", "An insect"],
  ["weather", "Wind or rain"], ["people", "People or machines"], ["unknown", "Don't know"]];
const ICON_PLAY = '<svg viewBox="0 0 12 14" aria-hidden="true"><path d="M1 1l10 6-10 6z"/></svg>';
const ICON_PAUSE = '<svg viewBox="0 0 12 14" aria-hidden="true"><path d="M1 1h3.5v12H1zM7.5 1H11v12H7.5z"/></svg>';

let queueRequest = null;

// The clips, and each species with its plate (possible species are not in data.json).
function loadQueue() {
  if (!queueRequest) {
    queueRequest = Promise.all([
      fetch("api/checks.json", { cache: "no-store" }).then((r) => {
        if (!r.ok) throw new Error(`Could not load the clips to check (${r.status})`);
        return r.json();
      }),
      fetch("art/manifest.json").then((r) => (r.ok ? r.json() : {})).catch(() => ({})),
    ]).then(([queue, art]) => {
      const birds = new Set(art.birds || []);
      const frogs = new Set(art.frogs || []);
      const species = queue.species.map((s, index) => {
        const frog = /amphibia/i.test(s.group || "");
        const key = slug(s.scientific);
        const image = key && (frog ? frogs.has(key) && `art/frogs/${key}.webp` : birds.has(key) && `art/birds/${key}.webp`);
        return { ...s, index, frog, image: image || "" };
      });
      return { species, byKey: new Map(species.map((s) => [s.key, s])), items: new Map(queue.items.map((i) => [i.id, i])) };
    }).catch((error) => {
      queueRequest = null;
      throw error;
    });
  }
  return queueRequest;
}

export function renderCheck(main, model, params) {
  const root = el("article", { class: "page check-page" });
  main.append(root);
  const status = el("p", { class: "account-error", role: "status" });
  // where the listener came from (a recording, Species, About): the way back after checking
  const from = /^#\/(site\/|species|about)/.test(params.from || "") ? params.from : null;
  const withFrom = (hash) => (from ? `${hash}${hash.includes("?") ? "&" : "?"}from=${encodeURIComponent(from)}` : hash);
  const backLabel = from && from.startsWith("#/site/") ? "Back to the recording" : "Back";
  const backLink = () => (from ? el("p", { class: "back" }, el("a", { href: from }, `← ${backLabel}`)) : null);
  // the page's content; like el(), it skips empty entries and unpacks lists
  const fill = (...children) => { root.replaceChildren(); append(root, children); };
  let destroyed = false;
  let onKey = null;

  // ---- one clip player for the page: a few seconds of a published hour ----------
  const audio = new Audio();
  audio.preload = "auto";
  let clip = null;     // { url, from, to }
  let view = null;     // the clip card on screen: { button, head }
  let frame = 0;
  let waiting = false;
  let onMetadata = null; // what to do once the clip's file has loaded (the latest request only)
  audio.addEventListener("loadedmetadata", () => {
    const go = onMetadata;
    onMetadata = null;
    if (go) go();
  });

  function drawClip() {
    if (!view || !clip) return;
    const playing = !audio.paused;
    view.button.innerHTML = `${playing ? ICON_PAUSE : ICON_PLAY}<span>${waiting ? "Loading…" : playing ? "Pause" : "Play the clip"}</span>`;
    view.button.setAttribute("aria-pressed", String(playing));
    const t = Math.min(Math.max(audio.currentTime, clip.from), clip.to);
    view.head.style.left = `${(100 * (t - clip.from)) / (clip.to - clip.from)}%`;
    view.head.hidden = !playing && !(audio.currentTime > clip.from && audio.currentTime < clip.to);
  }
  function tick() {
    cancelAnimationFrame(frame);
    if (clip && audio.currentTime >= clip.to) audio.pause();
    drawClip();
    if (!audio.paused) frame = requestAnimationFrame(tick);
  }
  function playClip(fromStart = false) {
    if (!clip) return;
    if (player.audio && !player.audio.paused) player.pause(); // one sound at a time
    const start = () => {
      if (!clip) return; // the round moved on before the clip loaded
      if (fromStart || audio.currentTime < clip.from || audio.currentTime >= clip.to - 0.05) audio.currentTime = clip.from;
      audio.play().catch((error) => {
        if (error && error.name !== "AbortError") status.textContent = "The clip could not play. Press Play to try again.";
      });
    };
    if (audio.src !== clip.url) {
      onMetadata = () => { if (clip) { audio.currentTime = clip.from; start(); } }; // only the latest clip's
      audio.src = clip.url;
      waiting = true;
      drawClip();
    } else {
      start();
    }
  }
  function toggleClip() {
    if (!audio.paused) audio.pause();
    else playClip();
  }
  audio.addEventListener("playing", () => { waiting = false; status.textContent = ""; tick(); });
  audio.addEventListener("waiting", () => { waiting = true; drawClip(); });
  audio.addEventListener("pause", () => { waiting = false; drawClip(); });
  audio.addEventListener("error", () => { waiting = false; status.textContent = "This clip could not be loaded."; drawClip(); });
  // Finding a spot in an hour-long file takes a few seconds (several requests to
  // the audio host); a quiet second element finds the next clip's spot while the
  // listener hears this one, so it starts in about half a second (the browser
  // shares what it fetched).
  const spare = new Audio();
  spare.preload = "metadata";
  spare.muted = true;
  let spareAt = 0;
  let upcoming = null; // the clip to find next
  spare.addEventListener("loadedmetadata", () => { spare.currentTime = spareAt; });
  function prefetch(item) {
    const url = item && model.segmentsById.get(item.segment_id)?.public_url;
    if (!url) return;
    spareAt = item.clip_from;
    if (spare.src === url) spare.currentTime = spareAt;
    else spare.src = url;
  }
  audio.addEventListener("playing", () => { if (upcoming) prefetch(upcoming); upcoming = null; });
  // the main player starting stops the clip
  const onPlayer = () => { if (player.audio && !player.audio.paused && !audio.paused) audio.pause(); };
  player.addEventListener("state", onPlayer);

  function clipCard(item) {
    const seg = model.segmentsById.get(item.segment_id);
    const length = item.clip_to - item.clip_from;
    const call = el("span", { class: "check-call" });
    call.style.left = `${(100 * (item.call_from - item.clip_from)) / length}%`;
    call.style.width = `${(100 * (item.call_to - item.call_from)) / length}%`;
    const head = el("span", { class: "check-head", hidden: true });
    const bar = el("button", { class: "check-bar", type: "button", "aria-label": "Play the clip from the start",
      onclick: () => playClip(true) }, call, head);
    const button = el("button", { class: "btn check-play", type: "button", onclick: toggleClip });
    clip = { url: seg.public_url, from: item.clip_from, to: item.clip_to };
    view = { button, head };
    const when = seg.start + item.call_from * 1000;
    drawClip();
    return el("figure", { class: "check-clip" }, bar,
      el("figcaption", {}, el("span", {}, `${seg.site.site_name} · ${fmtDay(when)}, ${fmtClock(when)}`),
        el("span", {}, `${Math.round(length)} s · the call is in the shaded part`)),
      button);
  }

  function header(sp) {
    return el("div", { class: "check-species" }, speciesThumb(sp, "check-thumb"),
      el("div", {},
        el("h1", {}, `Is this ${aOrAn(sp.name)} ${sp.name}?`),
        sp.possible ? el("p", { class: "muted" }, "A possible species: BirdNET was never quite sure it heard one here. Your answers decide whether it joins the atlas.") : null,
        sp.frog ? el("p", { class: "muted" }, "A frog.") : null));
  }

  // Signed out meanwhile (requestApi has forgotten the account): back to the
  // start, which now asks to sign in. Once only, so a server that keeps saying
  // 401 to a signed-in listener cannot send the page round in a loop.
  let restarted = false;
  function failed(error) {
    if (error.status === 401 && !restarted) {
      restarted = true;
      return start();
    }
    status.textContent = error.message;
  }

  // ---- landing: what checking is, and where to start ------------------------------
  async function start() {
    clip = view = null;
    audio.pause();
    fill(el("p", { class: "muted" }, "Loading…"));
    let user;
    let queue;
    try {
      [user, queue] = await Promise.all([currentUser(), loadQueue()]);
    } catch (error) {
      fill(el("h1", {}, "Help check the species"), status);
      status.textContent = error.message;
      return;
    }
    if (destroyed) return;
    const intro = [
      el("h1", {}, "Help check the species"),
      el("p", {}, "BirdNET, the program that names the birds and frogs in these recordings, is often right but not always. Listen to short clips and say whether it named the species correctly. Your answers decide which species the atlas can count on."),
      el("p", { class: "muted" }, "BirdNET's score is hidden, so it doesn't sway you. Now and then a clip we've already listened to comes up, which helps us weigh the answers. After those, you see what we heard."),
    ];
    if (!user) {
      fill(backLink(), ...intro, el("p", {}, "Checking needs an account, so answers can be told apart."),
        el("div", { class: "actions" }, el("a", { class: "btn btn-primary", href: libraryHref() }, "Sign in or create an account")));
      return;
    }
    if (params.species) {
      const sp = queue.byKey.get(params.species);
      if (sp) return round(queue, sp);
    }
    const me = await requestApi("checks/me").catch(() => null);
    const pick = (sp) => el("li", {}, el("a", { class: "sp-row", href: withFrom(`#/check?species=${encodeURIComponent(sp.key)}`) },
      speciesThumb(sp),
      el("span", { class: "sp-name" }, el("b", {}, sp.name), sp.scientific ? el("i", {}, sp.scientific) : null)));
    const birds = queue.species.filter((s) => !s.frog && !s.possible);
    const frogs = queue.species.filter((s) => s.frog && !s.possible);
    const possible = queue.species.filter((s) => s.possible);
    fill(backLink(), ...intro, status,
      me && me.checks ? el("p", {}, `You've checked ${plural(me.checks, "clip")} so far. Thank you!`) : null,
      el("div", { class: "actions" },
        el("button", { class: "btn btn-primary", type: "button", onclick: () => round(queue, null) }, "Start checking"),
        el("span", { class: "muted" }, "clips of any species, the ones most in need first")),
      el("h2", {}, "Or pick a species"),
      el("ul", { class: "sp-rows check-list" }, birds.map(pick)),
      frogs.length ? [el("h3", { class: "row-label" }, "Frogs"), el("ul", { class: "sp-rows check-list" }, frogs.map(pick))] : null,
      possible.length ? [el("h2", {}, "Possible species"),
        el("p", { class: "muted" }, "BirdNET thought it heard these but was never sure enough to list them. If enough people hear them too, they join the atlas."),
        el("ul", { class: "sp-rows check-list" }, possible.map(pick))] : null);
  }

  // ---- a round of clips ---------------------------------------------------------------
  async function round(queue, chosen) {
    fill(el("p", { class: "muted" }, "Finding clips…"));
    let batch;
    try {
      batch = await requestApi(`checks/next?n=${ROUND}${chosen ? `&species=${encodeURIComponent(chosen.key)}` : ""}`);
    } catch (error) {
      fill(status);
      return failed(error);
    }
    if (destroyed) return;
    const items = batch.items.map((id) => queue.items.get(id)).filter((item) => item && model.segmentsById.get(item.segment_id)?.public_url);
    if (!items.length) {
      fill(el("h1", {}, chosen ? `Every clip of the ${chosen.name} is checked` : "Every clip is checked"),
        el("p", {}, "You've answered all the clips there are for now. Thank you! New ones come with each new recording."),
        el("div", { class: "actions" }, el("a", { class: "btn", href: withFrom("#/check") }, "Pick another species"),
          from ? el("a", { class: "btn", href: from }, backLabel) : null));
      return;
    }
    let at = 0;
    let answered = 0;
    let busy = false;

    const show = () => {
      const item = items[at];
      const sp = queue.species[item.species];
      const dots = el("span", { class: "check-dots", "aria-hidden": "true" },
        items.map((_, i) => el("span", { class: i < at ? "done" : i === at ? "now" : "" })));
      const answers = el("div", { class: "check-answers" });
      const ask = () => {
        answers.replaceChildren(
          el("div", { class: "check-yesno" },
            el("button", { class: "btn btn-primary", type: "button", onclick: () => answer(item, sp, "right") }, "Yes, it is"),
            el("button", { class: "btn", type: "button", onclick: () => askWhat(item, sp) }, "No")),
          el("button", { class: "check-unsure", type: "button", onclick: () => answer(item, sp, "unsure") }, "Not sure"));
        onKey = (key) => {
          if (key === "1") answer(item, sp, "right");
          else if (key === "2") askWhat(item, sp);
          else if (key === "3") answer(item, sp, "unsure");
        };
      };
      const askWhat = () => {
        answers.replaceChildren(el("p", {}, el("b", {}, "What was it, if you know?")),
          el("div", { class: "check-whats" },
            WHATS.map(([what, label]) => el("button", { class: "btn", type: "button", onclick: () => answer(item, sp, "wrong", what) }, label))),
          el("button", { class: "check-unsure", type: "button", onclick: () => answer(item, sp, "wrong") }, "Skip"));
        onKey = null;
      };
      const answer = async (it, species, verdict, what = null) => {
        if (busy) return;
        busy = true;
        const keys = onKey;
        onKey = null; // no second answer by key while this one is saved
        for (const b of answers.querySelectorAll("button")) b.disabled = true;
        status.textContent = "";
        let result;
        try {
          result = await requestApi("checks/vote", { method: "POST", body: { item_id: it.id, verdict, what } });
        } catch (error) {
          busy = false;
          if (error.status === 409) return next(); // answered before, on another device
          for (const b of answers.querySelectorAll("button")) b.disabled = false;
          onKey = keys;
          return failed(error);
        }
        busy = false;
        answered += 1;
        if (result.key) return feedback(species, verdict, result.key);
        next();
      };
      // after a clip from the answer key: what we heard, gently
      const feedback = (species, verdict, key) => {
        const agree = verdict === key;
        answers.replaceChildren(
          el("p", { class: `check-key ${verdict === "unsure" ? "" : agree ? "agree" : "differ"}` },
            el("b", {}, agree
              ? (key === "right" ? `We heard ${aOrAn(species.name)} ${species.name} here too.` : `We didn't hear ${aOrAn(species.name)} ${species.name} here either.`)
              : (key === "right" ? `We think this one is ${aOrAn(species.name)} ${species.name}.` : `We don't think this one is ${aOrAn(species.name)} ${species.name}.`)),
            " ", agree ? "Thank you!" : verdict === "unsure" ? "Play it again to hear it." : "These can be tricky; play it again if you like."),
          el("div", { class: "actions" },
            el("button", { class: "btn btn-primary", type: "button", onclick: next }, "Next clip")));
        answers.querySelector(".btn-primary").focus();
        onKey = (key2) => { if (key2 === "Enter") next(); };
      };
      fill(
        el("p", { class: "back" }, from ? el("a", { href: from }, `← ${backLabel}`) : el("a", { href: "#/check" }, "← All species")),
        header(sp), status,
        el("p", { class: "check-count" }, el("span", {}, `Clip ${at + 1} of ${items.length}`), dots),
        clipCard(item), answers,
        el("p", { class: "muted check-keys" }, "Keys: space plays, 1 yes, 2 no, 3 not sure."));
      ask();
      upcoming = items[at + 1] || null;
      if (at > 0) playClip(true); // after an answer: the next clip plays by itself
      else prefetch(item);        // the first: found while the question is read
    };
    const next = () => {
      at += 1;
      if (at < items.length) return show();
      audio.pause();
      clip = view = null;
      onKey = null;
      fill(el("h1", {}, "Thank you"),
        el("p", {}, `That's ${plural(answered, "clip")} checked.`, chosen ? ` Every answer brings the ${chosen.name} closer to counting in the session summaries.` : ""),
        el("div", { class: "actions" },
          el("button", { class: "btn btn-primary", type: "button", onclick: () => round(queue, chosen) }, `Check ${ROUND} more`),
          el("a", { class: "btn", href: withFrom("#/check") }, chosen ? "Pick another species" : "Pick a species"),
          el("a", { class: "btn", href: from || "#/species" }, from ? backLabel : "Done")));
    };
    show();
  }

  const keydown = (event) => {
    if (event.target.closest("input, textarea, select") || event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key === " " && clip && !event.target.closest("button, a")) {
      event.preventDefault();
      toggleClip();
    } else if (onKey && ["1", "2", "3", "Enter"].includes(event.key) && !(event.key === "Enter" && event.target.closest("button, a"))) {
      onKey(event.key);
    }
  };
  document.addEventListener("keydown", keydown);
  start();

  return {
    destroy() {
      destroyed = true;
      cancelAnimationFrame(frame);
      audio.pause();
      audio.removeAttribute("src");
      spare.removeAttribute("src");
      spare.load();
      document.removeEventListener("keydown", keydown);
      player.removeEventListener("state", onPlayer);
    },
  };
}
