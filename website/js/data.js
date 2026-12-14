// Loads the published index (api/data.json) and turns it into the model the
// screens use: places (sites) grouped country › state › area, each with its
// recording sessions, each with its published hours (segments). Detections are
// loaded per hour on demand and cached on the segment.

import { HOUR, MINUTE, parseLocal, dateAt, slug } from "./util.js";

export const COUNTRY_NAMES = { AU: "Australia", DE: "Germany", MA: "Morocco" };
export const STATE_NAMES = {
  AU: { NSW: "New South Wales", QLD: "Queensland", VIC: "Victoria", TAS: "Tasmania", SA: "South Australia", WA: "Western Australia", NT: "Northern Territory", ACT: "Australian Capital Territory" },
  DE: { BW: "Baden-Württemberg", SL: "Saarland", BY: "Bavaria", RP: "Rhineland-Palatinate", HE: "Hesse", NW: "North Rhine-Westphalia" },
  MA: { "09": "Souss-Massa" }, // ISO 3166-2:MA region codes
};
export const ACTIVITY_BIN_SEC = 300;
// Bumped whenever the spectrogram images are redrawn: they keep their names on R2
// and are cached for a day, so the number makes browsers fetch the new ones.
// 2: 14 Dec 2026, true pitches (drawn with ffmpeg 8) and quiet hours lifted.
const SPECTROGRAM_VERSION = 2;

// Until sites.csv has an area for every place, these keep the list tidy.
function fallbackArea(site) {
  if (site.country_code === "AU" && site.region_code === "NSW") return Number(site.latitude) < -30 ? "New England" : "Northern Rivers";
  if (site.country_code === "AU" && site.region_code === "QLD") return "Sunshine Coast";
  if (site.country_code === "DE" && site.region_code === "BW") return "Black Forest";
  return "";
}

export const isFrog = (group) => /amphibia/i.test(String(group || ""));

// What kind of animal a BirdNET taxon group is. Mammals, insects and reptiles reach
// the site only once checked by ear (import_birdnet.py --confirmed-only).
const KINDS = { aves: "bird", amphibia: "frog", mammalia: "mammal", insecta: "insect", reptilia: "reptile" };
export const kindOf = (group) => KINDS[String(group || "").trim().toLowerCase()] || "bird";
export const KIND_PLURAL = { bird: "birds", frog: "frogs", mammal: "mammals", insect: "insects", reptile: "reptiles" };
export const OTHER_KINDS = ["mammal", "reptile", "insect"]; // after birds and frogs, in this order

// The species search lists a species at a place once BirdNET found at least this
// many of its calls there, or one was checked by ear: a single stray detection
// is not "heard here".
export const MIN_CALLS = 3;

// art/<kinds>/<scientific-name>.webp, listed in art/manifest.json by kind
function plateFor(scientific, kind, art) {
  const key = slug(scientific);
  const dir = KIND_PLURAL[kind];
  return key && art[dir]?.has(key) ? `art/${dir}/${key}.webp` : "";
}

export async function loadModel(url = "api/data.json") {
  const [response, art] = await Promise.all([
    fetch(url, { cache: "no-store" }),
    fetch("art/manifest.json", { cache: "no-store" }).then((r) => (r.ok ? r.json() : {})).catch(() => ({})),
  ]);
  if (!response.ok) throw new Error(`Could not load ${url} (${response.status})`);
  return buildModel(await response.json(), art);
}

export function buildModel(raw, art = {}) {
  const artSets = Object.fromEntries(Object.values(KIND_PLURAL).map((dir) => [dir, new Set(art[dir] || [])]));

  // Every species heard in a published hour; older indexes list names only.
  const allSpecies = (raw.species || []).map((entry, id) => {
    const info = typeof entry === "string" ? { name: entry } : entry || {};
    const scientific = String(info.scientific || "");
    const kind = kindOf(info.group);
    const frog = kind === "frog";
    return {
      id,
      name: String(info.name || ""),
      scientific,
      group: info.group || "",
      frog,
      kind,
      key: slug(scientific) || slug(info.name),
      image: plateFor(scientific, kind, artSets),
      counting: Boolean(info.counting), // has its own cut-off from the checks: counts in session summaries
      areaOnlyIn: new Set(info.area_only_in || []),
      places: new Map(), // site -> its calls there (see placeHeard)
    };
  });
  // [species id, calls, clearest call (second), its confidence, 5-minute bins, checked by ear]
  const parseHeard = (item) => {
    const sp = Array.isArray(item) ? allSpecies[item[0]] : null;
    if (!sp) return null;
    return { sp, calls: Number(item[1]) || 0, bestSec: Number(item[2]) || 0, bestConf: Number(item[3]) || 0, bins: (item[4] || []).map(Number), checked: Boolean(item[5]) };
  };

  const sites = new Map();
  for (const [id, site] of Object.entries(raw.sites || {})) {
    const country = COUNTRY_NAMES[site.country_code] || site.country_code || "Elsewhere";
    const state = (STATE_NAMES[site.country_code] || {})[site.region_code] || site.region_code || "";
    sites.set(id, {
      ...site,
      id,
      latitude: Number(site.latitude),
      longitude: Number(site.longitude),
      country,
      state,
      area: (site.area || "").trim() || fallbackArea(site),
      sessions: [],
      segments: [],
      speciesRaw: Array.isArray(site.species) ? site.species : null,
    });
  }

  const segments = [];
  for (const row of raw.segments || []) {
    const site = sites.get(row.site_id);
    const start = parseLocal(row.segment_start_local);
    const end = parseLocal(row.segment_end_local);
    if (!site || !Number.isFinite(start) || !Number.isFinite(end) || end <= start) continue;
    const durationSec = (end - start) / 1000;
    const count = Number(row.detection_count) || 0;
    let activity = Array.isArray(row.activity) && row.activity.length ? row.activity.map(Number) : null;
    if (!activity) {
      const n = Math.max(1, Math.ceil(durationSec / ACTIVITY_BIN_SEC));
      activity = Array(n).fill(count / n); // older index: spread the hour's total evenly
    }
    segments.push({
      ...row,
      site,
      start,
      end,
      durationSec,
      activity,
      detection_count: count,
      top_species: Array.isArray(row.top_species) ? row.top_species : [],
      species: undefined,
      heard: Array.isArray(row.species) ? row.species.map(parseHeard).filter(Boolean) : [],
      spectrogram_url: row.public_url ? String(row.public_url).replace(/\.opus(\?.*)?$/i, `.png?v=${SPECTROGRAM_VERSION}`) : "",
      detections: null,
    });
  }
  segments.sort((a, b) => a.start - b.start || a.segment_id.localeCompare(b.segment_id));
  const segmentsById = new Map(segments.map((s) => [s.segment_id, s]));

  const sessionsById = new Map();
  for (const seg of segments) {
    let session = sessionsById.get(seg.session_id);
    if (!session) {
      session = { id: seg.session_id, site: seg.site, meta: (raw.sessions || {})[seg.session_id] || {}, segments: [] };
      sessionsById.set(seg.session_id, session);
      seg.site.sessions.push(session);
    }
    session.segments.push(seg);
    seg.session = session;
    seg.site.segments.push(seg);
  }
  const sessions = [...sessionsById.values()];
  for (const session of sessions) {
    finishSession(session);
    session.heard = sessionHeard(session);
    // BirdNET goes through whole sessions: once any hour has detections, an
    // hour without them was listened to and had nothing it could name
    session.analysed = session.segments.some((s) => s.detections_url);
  }

  for (const site of sites.values()) {
    site.sessions.sort((a, b) => b.start - a.start);
    site.heard = placeHeard(site);
    site.hours = site.segments.length;
    site.detections = site.segments.reduce((n, s) => n + s.detection_count, 0);
    site.species = siteSpecies(site, artSets);
    site.birds = site.species.filter((s) => s.kind === "bird");
    site.frogs = site.species.filter((s) => s.kind === "frog");
    site.others = site.species.filter((s) => OTHER_KINDS.includes(s.kind)); // mammals and the like
    // One scale per place, so its sessions can be compared by eye.
    site.maxRate = Math.max(1, ...site.segments.flatMap((s) => s.activity));
  }

  const published = [...sites.values()].filter((s) => s.segments.length > 0);
  const tree = buildTree(published);
  const species = allSpecies.filter((sp) => sp.places.size > 0);

  return {
    raw,
    sites,
    publishedSites: published,
    segments,
    segmentsById,
    sessions,
    sessionsById,
    tree,
    species,
    speciesByKey: new Map(species.map((sp) => [sp.key, sp])),
    speciesByName: new Map(species.map((sp) => [sp.name, sp])),
    totals: { sites: published.length, sessions: sessions.length, hours: segments.length },
  };
}

// ---- species search ------------------------------------------------------------

// Each species in a session: calls, hours, the clearest call, and when it called
// (marks: [from, to] in five-minute steps, back-to-back ones joined).
function sessionHeard(session) {
  const heard = new Map();
  for (const seg of session.segments) {
    for (const h of seg.heard) {
      let e = heard.get(h.sp);
      if (!e) heard.set(h.sp, (e = { sp: h.sp, session, calls: 0, hours: 0, checked: false, best: null, marks: [] }));
      e.calls += h.calls;
      e.hours += 1;
      e.checked = e.checked || h.checked;
      if (!e.best || h.bestConf > e.best.conf) e.best = { seg, sec: h.bestSec, conf: h.bestConf, t: seg.start + h.bestSec * 1000 };
      for (const bin of h.bins) {
        const from = seg.start + bin * ACTIVITY_BIN_SEC * 1000;
        const to = Math.min(seg.end, from + ACTIVITY_BIN_SEC * 1000);
        const last = e.marks[e.marks.length - 1];
        if (last && from - last[1] < 1000) last[1] = to;
        else e.marks.push([from, to]);
      }
    }
  }
  return heard;
}

// Each species at a place, over its sessions (newest first). `counts` is whether
// the search lists the place for it; `areaOnly` whether the search may name only
// the area, because the species is on a sensitive list there.
function placeHeard(site) {
  const heard = new Map();
  for (const session of site.sessions) {
    for (const e of session.heard.values()) {
      let p = heard.get(e.sp);
      if (!p) heard.set(e.sp, (p = { sp: e.sp, site, calls: 0, hours: 0, checked: false, sessions: [] }));
      p.calls += e.calls;
      p.hours += e.hours;
      p.checked = p.checked || e.checked;
      p.sessions.push(e);
    }
  }
  for (const p of heard.values()) {
    p.counts = p.calls >= MIN_CALLS || p.checked;
    p.areaOnly = areaOnlyAt(p.sp, site);
    p.sp.places.set(site, p);
  }
  return heard;
}

export function areaOnlyAt(sp, site) {
  return sp.areaOnlyIn.has(site.country_code) || sp.areaOnlyIn.has(`${site.country_code}-${site.region_code}`);
}

// The places the search lists a species at, most calls first.
export function speciesPlaces(sp) {
  return [...sp.places.values()].filter((p) => p.counts).sort((a, b) => b.calls - a.calls);
}

// Species whose name or scientific name matches what was typed, best first:
// the start of the name, the start of a word, the start of a scientific word,
// then anywhere. Returns [{ sp, score }]; callers break ties.
export function findSpecies(list, query) {
  const plain = (s) => String(s || "").toLowerCase().replace(/[’']/g, "");
  const q = plain(query).trim();
  if (!q) return [];
  const found = [];
  for (const sp of list) {
    const name = plain(sp.name);
    const sci = plain(sp.scientific);
    const score = name.startsWith(q) ? 0
      : name.split(/[\s-]+/).some((w) => w.startsWith(q)) ? 1
      : sci.split(" ").some((w) => w.startsWith(q)) ? 2
      : name.includes(q) || sci.includes(q) ? 3 : -1;
    if (score >= 0) found.push({ sp, score });
  }
  return found;
}

// In which clock hours a species called, from the session entries' marks
// (counted in five-minute steps): 24 numbers.
export function callingHours(entries) {
  const counts = Array(24).fill(0);
  const step = ACTIVITY_BIN_SEC * 1000;
  for (const e of entries) {
    for (const [from, to] of e.marks) {
      for (let t = from; t < to; t += step) counts[new Date(t).getUTCHours()] += 1;
    }
  }
  return counts;
}

// "mostly 06:00–10:00": the shortest run of hours around the busiest one that
// holds most of the calling; nothing when that run is too long to say much
// (a few calls scattered through the night).
export function mostlyWhen(counts) {
  const total = counts.reduce((a, b) => a + b, 0);
  if (!total) return "";
  let lo = counts.indexOf(Math.max(...counts));
  let hi = lo;
  let sum = counts[lo];
  while (sum < total * 0.6 && hi - lo < 23) {
    const left = counts[(((lo - 1) % 24) + 24) % 24];
    const right = counts[(hi + 1) % 24];
    if (right >= left) sum += counts[(++hi) % 24];
    else sum += counts[(((--lo) % 24) + 24) % 24];
  }
  if (hi - lo >= 9) return "";
  const pad = (n) => String(((n % 24) + 24) % 24).padStart(2, "0");
  return `mostly ${pad(lo)}:00–${pad(hi + 1)}:00`;
}

// country › state › area › site. Sites without an area sit directly under their state.
function buildTree(sites) {
  const countries = new Map();
  for (const site of sites) {
    if (!countries.has(site.country)) countries.set(site.country, { kind: "country", name: site.country, children: new Map(), sites: [] });
    const country = countries.get(site.country);
    country.sites.push(site);
    if (!country.children.has(site.state)) country.children.set(site.state, { kind: "state", name: site.state, children: new Map(), sites: [], direct: [] });
    const state = country.children.get(site.state);
    state.sites.push(site);
    if (!site.area) {
      state.direct.push(site);
      continue;
    }
    if (!state.children.has(site.area)) state.children.set(site.area, { kind: "area", name: site.area, sites: [] });
    state.children.get(site.area).sites.push(site);
  }
  const byName = (a, b) => a.name.localeCompare(b.name);
  const finish = (node) => {
    node.hours = node.sites.reduce((n, s) => n + s.hours, 0);
    node.sites.sort((a, b) => String(a.site_name).localeCompare(String(b.site_name)));
    if (node.direct) node.direct.sort((a, b) => String(a.site_name).localeCompare(String(b.site_name)));
    if (node.children) {
      node.children = [...node.children.values()].sort(byName);
      node.children.forEach(finish);
    }
    return node;
  };
  return [...countries.values()].sort(byName).map(finish);
}

function siteSpecies(site, artSets) {
  let list;
  if (site.speciesRaw) {
    list = site.speciesRaw.map((sp) => ({ name: sp.name, scientific: sp.scientific || "", group: sp.group || "", calls: Number(sp.calls) || 0, hours: Number(sp.hours) || 0, checked: Boolean(sp.checked) }));
  } else {
    // Older index without per-site summaries: add up each hour's top species.
    const map = new Map();
    for (const seg of site.segments) {
      for (const sp of seg.top_species) {
        const e = map.get(sp.name) || { name: sp.name, scientific: "", group: sp.group || "", calls: 0, hours: 0, checked: false };
        e.calls += Number(sp.count) || 0;
        e.hours += 1;
        e.checked = e.checked || Boolean(sp.checked);
        map.set(sp.name, e);
      }
    }
    list = [...map.values()];
  }
  for (const sp of list) {
    sp.kind = kindOf(sp.group);
    sp.frog = sp.kind === "frog";
    sp.key = slug(sp.scientific);
    sp.image = plateFor(sp.scientific, sp.kind, artSets);
  }
  return list.sort((a, b) => b.calls - a.calls || a.name.localeCompare(b.name));
}

function finishSession(session) {
  const segs = session.segments;
  segs.sort((a, b) => a.start - b.start);
  const metaStart = parseLocal(session.meta.start_local);
  const metaEnd = parseLocal(session.meta.end_local);
  session.start = Number.isFinite(metaStart) ? Math.min(metaStart, segs[0].start) : segs[0].start;
  session.end = Number.isFinite(metaEnd) ? Math.max(metaEnd, segs[segs.length - 1].end) : segs[segs.length - 1].end;
  session.hours = segs.length;
  session.detections = segs.reduce((n, s) => n + s.detection_count, 0);
  session.hasDetections = session.detections > 0;
  session.season = segs[0].season || "";

  // Stretches of the recording that are not published.
  const gaps = [];
  let cursor = session.start;
  for (const seg of segs) {
    if (seg.start - cursor > 1000) gaps.push([cursor, seg.start]);
    cursor = Math.max(cursor, seg.end);
  }
  if (session.end - cursor > 1000) gaps.push([cursor, session.end]);
  session.gaps = gaps;

  // Sun times come with each hour, one pair per local date; neighbouring days
  // fill in for dates without a published hour (a few minutes off at most).
  const sunByDate = new Map();
  for (const seg of segs) {
    if (seg.local_date && !sunByDate.has(seg.local_date)) {
      sunByDate.set(seg.local_date, { rise: dateAt(seg.local_date, seg.sunrise), set: dateAt(seg.local_date, seg.sunset) });
    }
  }
  const rises = [];
  const sets = [];
  for (const key of [...sunByDate.keys()].sort()) {
    const sun = sunByDate.get(key);
    if (Number.isFinite(sun.rise)) rises.push(sun.rise);
    if (Number.isFinite(sun.set)) sets.push(sun.set);
  }
  for (const list of [rises, sets]) {
    if (!list.length) continue;
    list.unshift(list[0] - 24 * HOUR);
    list.push(list[list.length - 1] + 24 * HOUR);
  }
  const inSpan = (t) => t >= session.start - HOUR && t <= session.end + HOUR;
  session.sunrises = rises.filter(inSpan);
  session.sunsets = sets.filter(inSpan);
  // Every sunset and sunrise within a day of the session, for the chart's sky. The nearest ones
  // count even when they fall hours outside the recording: a 19:00-05:00 session in winter is
  // night all through, although no sun event lies within it.
  const near = (t) => t >= session.start - 24 * HOUR && t <= session.end + 24 * HOUR;
  session.sky = [...sets.filter(near).map((t) => ({ t, set: true })), ...rises.filter(near).map((t) => ({ t, set: false }))]
    .sort((a, b) => a.t - b.t);
}

// The published hour that contains a moment of a session, if any.
export function segmentAt(session, t) {
  return session.segments.find((s) => t >= s.start && t < s.end) || null;
}

// The busiest five minutes around sunrise ("dawn": an hour before to two after)
// or sunset ("evening": 90 minutes before to 45 after) in a session, from the
// chart's activity; null when nothing there reaches a chorus. Used by the
// session notes and the atlas's play button.
const CHORUS_MIN = 5; // detections in five minutes
export function chorusPeak(session, which) {
  const suns = which === "dawn" ? session.sunrises : session.sunsets;
  const sun = suns.find((t) => t >= session.start - HOUR && t <= session.end + HOUR);
  if (!sun) return null;
  const [from, to] = which === "dawn" ? [sun - HOUR, sun + 2 * HOUR] : [sun - 90 * MINUTE, sun + 45 * MINUTE];
  let best = null;
  for (const seg of session.segments) {
    seg.activity.forEach((count, i) => {
      const t = seg.start + i * ACTIVITY_BIN_SEC * 1000;
      if (t >= from && t < to && (!best || count > best.count)) best = { t, count };
    });
  }
  return best && best.count >= CHORUS_MIN ? best : null;
}

// What the atlas's play button plays at a place, always the same for a place:
// - an hour marked featured in segments.csv, from its start;
// - otherwise the session of the liveliest dawn hour (most detections), from
//   DAWN_LEAD before its sunrise, so every "Dawn chorus" starts the same way;
// - otherwise the liveliest hour, from its busiest five minutes;
// - otherwise the latest session, from DAWN_LEAD before sunrise (or its start).
// (The session notes' "Dawn chorus at its fullest" is chorusPeak, a different moment.)
// Returns { seg, at (seconds into seg), moment (ms), kind } or null.
const DAWN_LEAD = 10 * MINUTE; // "Dawn chorus" starts this long before sunrise (Tom, 27 Nov 2026)
export function quickListen(site) {
  const hours = site.segments.filter((s) => s.public_url);
  if (!hours.length) return null;
  const featured = hours.find((s) => s.featured === true);
  if (featured) return { ...startFrom(featured.session, featured.start), kind: "featured" };
  const liveliest = (list) => list.reduce((a, b) => (b.detection_count > a.detection_count ? b : a));
  const busiest = (seg) => {
    const bins = seg.activity || [];
    const peak = bins.reduce((best, v, i) => (v > bins[best] ? i : best), 0);
    return seg.start + Math.max(0, peak * ACTIVITY_BIN_SEC * 1000 - 10_000);
  };
  const dawns = hours.filter((s) => s.period === "dawn" && s.detection_count > 0);
  if (dawns.length) {
    const seg = liveliest(dawns);
    const sunrise = seg.session.sunrises.find((t) => t > seg.start - HOUR && t < seg.end + HOUR);
    const t = sunrise ? sunrise - DAWN_LEAD : seg.start;
    return { ...startFrom(seg.session, t), kind: "dawn" };
  }
  const busy = hours.filter((s) => s.detection_count > 0);
  if (busy.length) {
    const seg = liveliest(busy);
    return { ...startFrom(seg.session, busiest(seg)), kind: "busiest" };
  }
  const session = site.sessions.find((s) => s.segments.some((x) => x.public_url));
  const sunrise = session.sunrises.find((t) => t >= session.start && t <= session.end);
  return { ...startFrom(session, sunrise ? sunrise - DAWN_LEAD : session.start), kind: sunrise ? "dawn" : "start" };
}

// the published hour holding moment t (or the next one after it), and where in it to start
function startFrom(session, t) {
  const hours = session.segments.filter((s) => s.public_url);
  const seg = hours.find((s) => t >= s.start && t < s.end) || hours.find((s) => s.start >= t) || hours[hours.length - 1];
  const moment = Math.min(Math.max(t, seg.start), seg.end);
  return { seg, at: (moment - seg.start) / 1000, moment };
}

const pending = new Map();
export function loadDetections(seg) {
  if (seg.detections) return Promise.resolve(seg.detections);
  if (!seg.detections_url) {
    seg.detections = [];
    return Promise.resolve(seg.detections);
  }
  if (!pending.has(seg.segment_id)) {
    const task = fetch(`api/${seg.detections_url}`)
      .then((r) => {
        if (!r.ok) throw new Error(`detections ${r.status}`);
        return r.json();
      })
      .then((data) => {
        seg.detections = (data.detections || [])
          .map((d) => ({
            ...d,
            start_sec: Number(d.start_sec),
            end_sec: Number(d.end_sec),
            confidence: Number(d.confidence) || 0,
            n: Number(d.n) || 1,
            checked: d.review_status === "confirmed",
            frog: isFrog(d.group),
            kind: kindOf(d.group),
          }))
          .filter((d) => Number.isFinite(d.start_sec));
        return seg.detections;
      })
      .catch((err) => {
        pending.delete(seg.segment_id);
        throw err;
      });
    pending.set(seg.segment_id, task);
  }
  return pending.get(seg.segment_id);
}

export { MINUTE };
