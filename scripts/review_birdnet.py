#!/usr/bin/env python3
"""Check BirdNET detections by ear, then turn the checks into review statuses
and per-species confidence thresholds.

Two kinds of check, on a local web page (serve):

  * Species sample: for each species, a random sample of detections spread
    over the score range, taken from the raw BirdNET results (so also below
    the import threshold). Scores are hidden while you listen. From the
    right/wrong marks, apply estimates how often BirdNET is right at each score
    (logistic regression on the logit of the score) and sets each species'
    threshold where it is right --target of the time (default 90%), following
    Wood & Kahl (2024), "Guidelines for appropriate use of BirdNET scores and
    other detector outputs", Journal of Ornithology.
  * Hour check: for each published hour (or the hours given with --hours),
    each species' best imported detection in that hour. Right confirms that
    species in that hour, wrong rejects it.

Marks are saved as you click, in <metadata>/birdnet_reviews.csv.

  serve   start the page on http://127.0.0.1:8765 (this computer only)
  apply   set review_status in birdnet_detections.csv (confirmed / rejected)
          and write species_thresholds.csv to the metadata folder; then
          re-import with import_birdnet.py --species-thresholds to use them.
          A species gets its own threshold (status "counting") only once it
          has 30 checks from 2 places (--min-reviews, --min-places) and the
          checks clearly support one; until then, or when the checks are
          unclear or show BirdNET is often wrong, it keeps the usual import
          cut-off (give the same --min-confidence / --group-min-confidence as
          at import). Nothing is hidden automatically: a threshold of 1.00,
          written by hand, hides a species.

Examples:
  python3 scripts/review_birdnet.py serve --archive-root /media/USER/archive/soundscape_atlas \\
      --only AU_NSW_BOOMERANG_FALLS --top 10
  python3 scripts/review_birdnet.py apply --dry-run

An answer key (clips listeners may later be given too): only published audio,
no sensitive or out-of-range species, no hour check:
  python3 scripts/review_birdnet.py serve --archive-root /media/USER/archive/soundscape_atlas \\
      --published-only --no-hours --top 30 --per-species 4
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import random
import subprocess
import sys
import threading
from collections import Counter, defaultdict
from datetime import datetime, timedelta
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Dict, List, Optional, Tuple

sys.dont_write_bytecode = True  # keep scripts/ free of __pycache__
from ingest_recordings import default_metadata_dir, read_csv, require_metadata_dir, write_csv_atomic  # noqa: E402
from import_birdnet import (  # noqa: E402
    NO_DETECTION_CLASSES, NON_BIRD_CLASSES, RESULTS_DIR, Chooser, find_result_files, load_geomodel, parse_results,
    species_key,
)

REVIEWS = "birdnet_reviews.csv"
LISTENER_CHECKS = "listener_checks.csv"  # written by listener_checks.py import
THRESHOLDS = "species_thresholds.csv"
REVIEW_FIELDS = ["item_id", "kind", "segment_id", "scientific_name", "common_name", "taxon_group",
                 "start_sec", "end_sec", "confidence", "verdict", "reviewed_at"]
THRESHOLD_FIELDS = ["scientific_name", "common_name", "taxon_group", "threshold", "status", "target_precision",
                    "method", "n_reviewed", "n_right", "n_places", "updated"]
VERDICTS = ("right", "wrong", "unsure")
STATUS = {"right": "confirmed", "wrong": "rejected"}
BANDS = [(0.25, 0.5), (0.5, 0.75), (0.75, 0.9), (0.9, 1.01)]
PAD = 1.0  # seconds of context either side of the detection


# --- items -----------------------------------------------------------------

def clip_key(segment_id: str, start: float, end: float) -> str:
    return hashlib.sha1(f"{segment_id}:{start:.2f}:{end:.2f}".encode()).hexdigest()[:16]


def make_item(kind: str, det: dict, segments: Dict[str, dict], sites: Dict[str, dict], count: int = 0,
              note: str = "") -> dict:
    seg = segments[det["segment_id"]]
    key = species_key(det["common"], det["scientific"])
    item_id = (f"{kind}:{det['segment_id']}:{key}:{int(round(det['start'] * 10))}" if kind in ("sample", "find")
               else f"hour:{det['segment_id']}:{key}")
    clip_from = max(0.0, det["start"] - PAD)
    length = det["end"] + PAD - clip_from
    try:
        when = datetime.fromisoformat(seg["segment_start_local"]) + timedelta(seconds=det["start"])
        label = when.strftime("%Y-%m-%d %H:%M:%S")
        hour = datetime.fromisoformat(seg["segment_start_local"]).strftime("%Y-%m-%d %H:%M")
    except ValueError:
        label, hour = f"{det['start']:.0f} s", det["segment_id"]
    return {
        "id": item_id, "kind": kind, "segment_id": det["segment_id"], "species_key": key,
        "scientific": det["scientific"], "common": det["common"], "group": det.get("group", ""),
        "start": det["start"], "end": det["end"], "confidence": det["confidence"], "count": count,
        "clip": clip_key(det["segment_id"], det["start"], det["end"]),
        "clip_from": clip_from, "clip_length": length,
        "win_from": (det["start"] - clip_from) / length, "win_to": (det["end"] - clip_from) / length,
        "site": sites.get(seg["site_id"], {}).get("site_name", seg["site_id"]), "time": label, "hour": hour,
        "note": note,
    }


def public_parts(metadata_dir: Path, segments: Dict[str, dict]) -> Dict[str, Tuple[float, float]]:
    """Published segments: segment_id -> (from, to), the seconds of it that are in the public audio."""
    from build_web_metadata import cut_to_window, public_window  # the website's own rule for the window
    _, session_rows = read_csv(metadata_dir / "sessions.csv")
    sessions = {row["session_id"]: row for row in session_rows}
    parts = {}
    for segment_id, seg in segments.items():
        if seg.get("published", "").strip().lower() != "true":
            continue
        cut, offset, length = cut_to_window(seg, public_window(sessions.get(seg["session_id"], {})))
        if cut is not None:
            parts[segment_id] = (offset, offset + length) if length else (0.0, math.inf)
    return parts


class PlaceList:
    """One of the scripts' species CSVs whose rows apply in some places: column holds
    countries ("AU") or country-states ("AU-NSW"), several separated by spaces ("AU DE").
    Applied by place, as build_web_metadata.py does."""

    def __init__(self, csv_path: Path, sites: Dict[str, dict], column: str):
        self.sites = sites
        self.where: Dict[str, set] = defaultdict(set)
        if csv_path.exists():
            for row in read_csv(csv_path)[1]:
                codes = set((row.get(column) or "").upper().split())
                for col in ("scientific_name", "common_name"):
                    name = row.get(col, "").strip().lower()
                    if name and codes:
                        self.where[name] |= codes

    def __len__(self) -> int:
        return len(self.where)

    def covers(self, scientific: str, common: str, site_id: str) -> bool:
        site = self.sites.get(site_id, {})
        country = str(site.get("country_code") or "").strip().upper()
        places = {country, f"{country}-{str(site.get('region_code') or '').strip().upper()}"}
        return any(self.where.get(name.strip().lower(), set()) & places for name in (scientific, common) if name)


class SensitiveList(PlaceList):
    """sensitive_species.csv where each list applies (applies_in): a species on the
    German list is not sensitive at an Australian place."""

    def __init__(self, csv_path: Path, sites: Dict[str, dict]):
        super().__init__(csv_path, sites, "applies_in")


class OutOfRangeList(PlaceList):
    """out_of_range_species.csv where each species does not live (not_in): Eurasian
    Curlew is a misidentification in Australia but not in Germany or Morocco."""

    def __init__(self, csv_path: Path, sites: Dict[str, dict]):
        super().__init__(csv_path, sites, "not_in")


def sample_items(results: List[Path], segments, sites, only, top, species_filter, per_species, min_conf, seed,
                 allowed: Optional[Dict[str, Tuple[float, float]]] = None, out_of_range: Optional[OutOfRangeList] = None,
                 choose: Optional[Chooser] = None, sensitive: Optional[SensitiveList] = None):
    """allowed: only detections inside these parts of segments (public_parts); out_of_range: leave out
    species where they do not live; choose: only the calls import_birdnet.py would import (taxon groups and
    Geomodel); sensitive: leave out species a sensitive list covers at their place."""
    by_species = collect_detections(results, segments, only, min_conf, allowed, out_of_range, choose, sensitive)
    return [make_item("sample", d, segments, sites)
            for d in pick_sample(by_species, segments, top, species_filter, per_species, seed)]


def chooser_for(results: List[Path]) -> Chooser:
    """import_birdnet.py's choice (birds and frogs, plausible at the place by the Geomodel)
    for these results, so samples from the all-groups run match what is imported."""
    return Chooser(load_geomodel(find_result_files(results)))


def collect_detections(results: List[Path], segments, only, min_conf,
                       allowed: Optional[Dict[str, Tuple[float, float]]] = None,
                       out_of_range: Optional[OutOfRangeList] = None,
                       choose: Optional[Chooser] = None,
                       sensitive: Optional[SensitiveList] = None) -> Dict[str, List[dict]]:
    """BirdNET's raw detections by species key, filtered as sample_items describes."""
    by_species: Dict[str, List[dict]] = defaultdict(list)
    for path in find_result_files(results):
        detections, problem = parse_results(path)
        if problem:
            continue
        for d in detections:
            name = d.common.strip().lower()
            seg = segments.get(d.segment_id)
            if (name in NON_BIRD_CLASSES or name in NO_DETECTION_CLASSES or seg is None
                    or d.confidence < min_conf or (only and only not in (seg["site_id"], seg["session_id"]))):
                continue
            if out_of_range is not None and out_of_range.covers(d.scientific, d.common, seg.get("site_id", "")):
                continue
            if choose is not None and choose(d, seg.get("session_id", "")):
                continue
            if sensitive is not None and sensitive.covers(d.scientific, d.common, seg.get("site_id", "")):
                continue
            if allowed is not None:
                part = allowed.get(d.segment_id)
                if part is None or d.start < part[0] or d.end > part[1]:
                    continue
            by_species[species_key(d.common, d.scientific)].append({
                "segment_id": d.segment_id, "common": d.common, "scientific": d.scientific,
                "start": d.start, "end": d.end, "confidence": d.confidence, "group": d.group})
    return by_species


def pick_sample(by_species: Dict[str, List[dict]], segments, top, species_filter, per_species, seed) -> List[dict]:
    """per_species detections of each species, spread over the score bands and the places.

    The same results and seed always give the same picks, and a bigger per_species keeps
    the smaller one's picks (so marks made on a small sample stay part of a bigger one)."""
    order = sorted(by_species, key=lambda k: -len(by_species[k]))
    if species_filter:
        wanted = {s.strip().lower() for s in species_filter}
        order = [k for k in order if k in wanted or by_species[k][0]["common"].strip().lower() in wanted]
    if top:
        order = order[:top]
    per_band = max(1, math.ceil(per_species / len(BANDS)))
    items = []
    for key in order:
        rng = random.Random(f"{seed}:{key}")  # the same sample every time for the same results
        picked = []
        for lo, hi in BANDS:
            # spread over the places: a few from each in turn, so thresholds rest on more than one place
            by_place: Dict[str, List[dict]] = defaultdict(list)
            for d in sorted((d for d in by_species[key] if lo <= d["confidence"] < hi),
                            key=lambda d: (d["segment_id"], d["start"])):
                by_place[segments[d["segment_id"]]["site_id"]].append(d)
            place_order = sorted(by_place)
            rng.shuffle(place_order)
            for place in place_order:
                rng.shuffle(by_place[place])
            band: List[dict] = []
            while len(band) < per_band and any(by_place.values()):
                for place in place_order:
                    if by_place[place] and len(band) < per_band:
                        band.append(by_place[place].pop())
            picked += band
        rng.shuffle(picked)
        items += picked
    return items


QUIET_GROUPS = {"Mammalia", "Reptilia"}  # finds: these are offered even when BirdNET was unsure
GROUP_WORDS = {"Aves": "bird", "Amphibia": "frog", "Mammalia": "mammal", "Insecta": "insect", "Reptilia": "reptile"}


def watch_list(path: Path) -> List[str]:
    """scripts/watch_species.csv: genera ("Ninox") or species ("Lewinia pectoralis"), lower case."""
    if not path.exists():
        return []
    _, rows = read_csv(path)
    return [r["match"].strip().lower() for r in rows if r.get("match", "").strip()]


def watched(scientific: str, watch: List[str]) -> bool:
    name = scientific.strip().lower()
    return any(name == w or name.startswith(w + " ") for w in watch)


def find_items(results: List[Path], metadata_dir: Path, segments, sites, min_likely: float, min_best: float,
               per_species: int, interesting: bool = False, species: List[str] = (),
               all_audio: bool = False) -> List[dict]:
    """The best calls of each species BirdNET heard in the published audio that the site
    does not show at that place yet: any animal group (run_birdnet.py --groups ...),
    plausible there by BirdNET's location model (<session>.geomodel.csv beside the
    results, the week's probability at least min_likely), with a call of at least
    min_best (any call for mammals and reptiles). Out-of-range species are left out;
    sensitive ones are kept (this page is for Tom) and marked.

    interesting: only mammals and reptiles, species on a sensitive list and species on
    Tom's watch list (scripts/watch_species.csv); for the last two a call of 0.35 will do.
    A sensitive species counts as new even where BirdNET found it above the cut-off: the
    site leaves it out at places published exactly, so nobody has heard it there.

    species: only these species (common or scientific names), whether on the site or not
    and however unlikely, per_species clips from each session; all_audio: unpublished
    hours too."""
    allowed = public_parts(metadata_dir, segments)
    here = Path(__file__).resolve().parent
    out_of_range = OutOfRangeList(here / "out_of_range_species.csv", sites)
    sensitive = SensitiveList(here / "sensitive_species.csv", sites)
    watch = watch_list(here / "watch_species.csv")
    by_species = collect_detections(results, segments, None, 0.25, None if all_audio else allowed, out_of_range)
    wanted = {name.strip().lower() for name in species}
    if wanted:
        by_species = {k: v for k, v in by_species.items() if k in wanted or v[0]["common"].strip().lower() in wanted}
    _, rows = read_csv(metadata_dir / "birdnet_detections.csv")
    on_site: Dict[str, set] = defaultdict(set)
    judged = set()  # calls already marked wrong: not offered again
    for row in rows:
        seg = segments.get(row["segment_id"])
        key = species_key(row["common_name"], row["scientific_name"])
        if row.get("review_status") == "rejected":
            judged.add((row["segment_id"], key, int(round(float(row["start_sec"] or 0) * 10))))
        elif seg and row["segment_id"] in allowed:
            on_site[seg["site_id"]].add(key)
    likely: Dict[Tuple[str, str], float] = {}
    for folder in results:
        for path in folder.glob("*/*.geomodel.csv"):
            session_id = path.name[: -len(".geomodel.csv")]
            _, geo_rows = read_csv(path)
            for r in geo_rows:
                likely[(session_id, r["scientific_name"].strip().lower())] = float(r.get("p_week") or 0)
    found = []
    for key, dets in by_species.items():
        group = dets[0]["group"] or ""
        if group in ("Anthropogenic", "Geophony", "Music") or key == "homo sapiens":
            continue
        by_place: Dict[str, List[dict]] = defaultdict(list)  # by session when species are named
        for d in dets:
            if (d["segment_id"], key, int(round(d["start"] * 10))) not in judged:
                seg = segments[d["segment_id"]]
                by_place[seg["session_id"] if wanted else seg["site_id"]].append(d)
        for place, place_dets in by_place.items():
            site_id = segments[place_dets[0]["segment_id"]]["site_id"]
            is_sensitive = sensitive.covers(place_dets[0]["scientific"], place_dets[0]["common"], site_id)
            if wanted:
                published = any(d["segment_id"] in allowed for d in place_dets)
                found.append((False, group, -max(d["confidence"] for d in place_dets), key, place, place_dets, 1.0,
                              "" if published else " · not published"))
                continue
            if key in on_site[site_id] and not is_sensitive:
                continue
            p = max(likely.get((segments[d["segment_id"]]["session_id"], d["scientific"].strip().lower()), 0.0)
                    for d in place_dets)
            best = max(d["confidence"] for d in place_dets)
            special = is_sensitive or watched(place_dets[0]["scientific"], watch)
            if interesting and not (special or group in QUIET_GROUPS):
                continue
            needed = 0.35 if interesting and special else min_best
            if p < min_likely or (best < needed and group not in QUIET_GROUPS):
                continue
            found.append((group not in QUIET_GROUPS, group, -best, key, place, place_dets, p, ""))
    items = []
    for _, group, _, key, place, place_dets, p, extra in sorted(found, key=lambda f: f[:5]):
        picked: List[dict] = []
        for d in sorted(place_dets, key=lambda d: -d["confidence"]):
            if all(abs(d["start"] - x["start"]) >= 3 or d["segment_id"] != x["segment_id"] for x in picked):
                picked.append(d)
            if len(picked) == per_species:
                break
        site_id = segments[place_dets[0]["segment_id"]]["site_id"]
        flag = " · on a sensitive list" if sensitive.covers(place_dets[0]["scientific"], place_dets[0]["common"],
                                                             site_id) else ""
        note = f"{GROUP_WORDS.get(group, group.lower() or 'animal')} · {len(place_dets)} call(s) found here{flag}{extra}"
        items += [make_item("find", d, segments, sites, len(place_dets), note) for d in picked]
    return items


def hour_items(metadata_dir: Path, segments, sites, only, hours):
    _, rows = read_csv(metadata_dir / "birdnet_detections.csv")
    if hours:
        chosen = set(hours)
    else:
        chosen = {s for s, row in segments.items() if row.get("published", "").strip().lower() == "true"}
    chosen = {s for s in chosen if s in segments and (not only or only in (segments[s]["site_id"], segments[s]["session_id"]))}
    best: Dict[Tuple[str, str], dict] = {}
    count: Counter = Counter()
    for row in rows:
        if row["segment_id"] not in chosen:
            continue
        try:
            det = {"segment_id": row["segment_id"], "common": row["common_name"], "scientific": row["scientific_name"],
                   "start": float(row["start_sec"]), "end": float(row["end_sec"]), "confidence": float(row["confidence"])}
        except ValueError:
            continue
        key = (row["segment_id"], species_key(det["common"], det["scientific"]))
        count[key] += 1
        if key not in best or det["confidence"] > best[key]["confidence"]:
            best[key] = det
    ordered = sorted(best.items(), key=lambda kv: (kv[0][0], -kv[1]["confidence"]))
    return [make_item("hour", det, segments, sites, count[key]) for key, det in ordered]


# --- serving ---------------------------------------------------------------

def spectrogram_image(ffmpeg_input: List[str], out: Path, sr: int = 32000, top_hz: int = 12000) -> bool:
    """Draw a clip's spectrogram (0-12 kHz) with numpy/matplotlib; False if they are missing."""
    try:
        import numpy as np
        import matplotlib
        matplotlib.use("Agg")
        import matplotlib.pyplot as plt
    except ImportError:
        return False
    pcm = subprocess.run(ffmpeg_input + ["-ac", "1", "-ar", str(sr), "-f", "f32le", "-"], capture_output=True).stdout
    x = np.frombuffer(pcm, dtype=np.float32)
    n, hop = 1024, 256
    if x.size < n:
        return False
    frames = np.lib.stride_tricks.sliding_window_view(x, n)[::hop] * np.hanning(n)
    power = np.abs(np.fft.rfft(frames, axis=1)[:, : int(top_hz * n / sr)]) ** 2
    db = 10 * np.log10(power.T + 1e-12)
    vmax = float(np.percentile(db, 99.8))
    plt.imsave(out, db, cmap="magma", vmin=vmax - 60, vmax=vmax, origin="lower", pil_kwargs={"quality": 85})
    return True


class Review:
    def __init__(self, archive_root: Path, metadata_dir: Path, items: List[dict], segments: Dict[str, dict]):
        self.archive_root = archive_root
        self.path = metadata_dir / REVIEWS
        self.items = {item["id"]: item for item in items}
        self.clips = {item["clip"]: item for item in items}
        self.segments = segments
        self.cache = archive_root / "birdnet" / "review_clips"
        self.lock = threading.Lock()
        # Separate queues, so a clip you press play on never waits behind spectrograms.
        self.ffmpeg = {"mp3": threading.Semaphore(2), "jpg": threading.Semaphore(3)}
        self.reviews: Dict[str, dict] = {}
        if self.path.exists():
            _, rows = read_csv(self.path)
            self.reviews = {row["item_id"]: row for row in rows}

    def source(self, segment_id: str) -> Optional[Path]:
        seg = self.segments[segment_id]
        wav = self.archive_root / "audio" / "working_wav" / seg["site_id"] / f"{segment_id}.wav"
        if wav.exists():
            return wav
        opus = self.archive_root / seg.get("listening_opus_path", "")
        return opus if seg.get("listening_opus_path") and opus.exists() else None

    def clip(self, key: str, ext: str) -> Optional[Path]:
        item = self.clips.get(key)
        if item is None:
            return None
        out = self.cache / f"{key}.{ext}"
        if out.exists():
            return out
        src = self.source(item["segment_id"])
        if src is None:
            return None
        self.cache.mkdir(parents=True, exist_ok=True)
        tmp = out.with_name(f"{key}.{threading.get_ident()}.tmp.{ext}")
        cmd = ["ffmpeg", "-hide_banner", "-nostdin", "-loglevel", "error", "-y",
               "-ss", f"{item['clip_from']:.3f}", "-t", f"{item['clip_length']:.3f}", "-i", str(src)]
        with self.ffmpeg[ext]:
            if ext == "mp3":
                ok = subprocess.run(cmd + ["-c:a", "libmp3lame", "-b:a", "128k", str(tmp)]).returncode == 0
            else:
                ok = spectrogram_image(cmd, tmp) or subprocess.run(cmd + [
                    "-lavfi", "aformat=channel_layouts=mono,showspectrumpic=s=1024x512:legend=0:color=magma"
                    ":stop=12000:drange=70,scale=640:200", "-frames:v", "1", str(tmp)]).returncode == 0
            ok = ok and tmp.exists()
        if not ok:
            tmp.unlink(missing_ok=True)
            return None
        tmp.replace(out)
        return out

    def mark(self, item_id: str, verdict: str) -> bool:
        item = self.items.get(item_id)
        if item is None or verdict not in VERDICTS + ("",):
            return False
        with self.lock:
            if verdict:
                self.reviews[item_id] = {
                    "item_id": item_id, "kind": item["kind"], "segment_id": item["segment_id"],
                    "scientific_name": item["scientific"], "common_name": item["common"],
                    "taxon_group": item["group"], "start_sec": f"{item['start']:.2f}", "end_sec": f"{item['end']:.2f}",
                    "confidence": f"{item['confidence']:.4f}", "verdict": verdict,
                    "reviewed_at": datetime.now().isoformat(timespec="seconds"),
                }
            else:
                self.reviews.pop(item_id, None)
            write_csv_atomic(self.path, REVIEW_FIELDS, sorted(self.reviews.values(), key=lambda r: r["item_id"]))
        return True

    def payload(self) -> dict:
        public = ("id", "kind", "segment_id", "species_key", "scientific", "common", "group", "count",
                  "clip", "win_from", "win_to", "site", "time", "hour", "note")
        items = [{k: item[k] for k in public} for item in self.items.values()]
        return {
            "sample": [i for i in items if i["kind"] == "sample"],
            "hours": [i for i in items if i["kind"] == "hour"],
            "finds": [i for i in items if i["kind"] == "find"],
            "verdicts": {k: r["verdict"] for k, r in self.reviews.items() if k in self.items},
            "reviews_file": str(self.path),
        }


def make_handler(review: Review):
    class Handler(BaseHTTPRequestHandler):
        def send(self, code: int, body: bytes, kind: str) -> None:
            self.send_response(code)
            self.send_header("Content-Type", kind)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store" if kind.startswith(("application", "text")) else "max-age=86400")
            self.end_headers()
            self.wfile.write(body)

        def do_GET(self) -> None:  # noqa: N802
            if self.path == "/":
                self.send(200, PAGE.encode("utf-8"), "text/html; charset=utf-8")
            elif self.path == "/api/items":
                self.send(200, json.dumps(review.payload()).encode("utf-8"), "application/json")
            elif self.path.startswith("/clip/") and self.path.count(".") == 1:
                key, ext = self.path[len("/clip/"):].split(".")
                path = review.clip(key, ext) if ext in ("mp3", "jpg") else None
                if path is None:
                    self.send(404, b"not found", "text/plain")
                else:
                    self.send(200, path.read_bytes(), "audio/mpeg" if ext == "mp3" else "image/jpeg")
            else:
                self.send(404, b"not found", "text/plain")

        def do_POST(self) -> None:  # noqa: N802
            if self.path != "/api/verdict":
                self.send(404, b"not found", "text/plain")
                return
            try:
                data = json.loads(self.rfile.read(int(self.headers.get("Content-Length", 0))))
                ok = review.mark(str(data.get("id", "")), str(data.get("verdict", "")))
            except (ValueError, OSError):
                ok = False
            self.send(200 if ok else 400, json.dumps({"ok": ok}).encode(), "application/json")

        def log_message(self, *args) -> None:
            pass

    return Handler


def cmd_serve(args) -> int:
    metadata_dir = require_metadata_dir(args.metadata_dir)
    _, seg_rows = read_csv(metadata_dir / "segments.csv")
    _, site_rows = read_csv(metadata_dir / "sites.csv")
    segments = {row["segment_id"]: row for row in seg_rows}
    sites = {row["site_id"]: row for row in site_rows}
    results = [Path(p).expanduser() for p in args.results] or [args.archive_root / RESULTS_DIR]
    allowed, skip, sensitive = None, None, None
    if args.published_only:
        # clips listeners may hear later too: published audio only, nothing a sensitive list
        # covers at its place, nothing known to be out of range
        allowed = public_parts(metadata_dir, segments)
        here = Path(__file__).resolve().parent
        skip = OutOfRangeList(here / "out_of_range_species.csv", sites)
        sensitive = SensitiveList(here / "sensitive_species.csv", sites)
        print(f"Published only: {len(allowed)} published hours; {len(sensitive)} sensitive names left out where "
              f"their list applies, {len(skip)} out-of-range names.")
    if args.recheck:
        # clips already checked, back on the page with their marks, to listen again (a new mark replaces the old)
        wanted = {name.strip().lower() for name in args.recheck}
        _, review_rows = read_csv(metadata_dir / REVIEWS)
        items = []
        for r in review_rows:
            if r["kind"] not in ("sample", "find") or r["segment_id"] not in segments or not (
                    r["common_name"].strip().lower() in wanted or r["scientific_name"].strip().lower() in wanted):
                continue
            det = {"segment_id": r["segment_id"], "common": r["common_name"], "scientific": r["scientific_name"],
                   "start": float(r["start_sec"]), "end": float(r["end_sec"]), "confidence": float(r["confidence"] or 0),
                   "group": r.get("taxon_group", "")}
            items.append(make_item(r["kind"], det, segments, sites, note=f"checked before: {r['verdict']}"))
        print(f"Recheck: {len(items)} clip(s) checked before.")
    elif args.finds:
        # only finds: from the all-groups results (or --results)
        found_in = [Path(p).expanduser() for p in args.results] or [args.archive_root / "birdnet_allgroups"]
        items = find_items(found_in, metadata_dir, segments, sites, args.min_likely, args.find_min_best, args.per_find,
                           args.interesting, args.species, args.all_audio)
        print(f"Finds: {len(items)} clip(s) of {len({(i['species_key'], i['site']) for i in items})} species "
              f"not on the site at their place yet.")
    else:
        items = sample_items(results, segments, sites, args.only, args.top, args.species, args.per_species,
                             args.min_conf, args.seed, allowed, skip, chooser_for(results), sensitive)
        if not args.no_hours:
            items += hour_items(metadata_dir, segments, sites, args.only, args.hours)
    if not items:
        print("Nothing to review: no BirdNET results or hours match.", file=sys.stderr)
        return 2
    review = Review(args.archive_root, metadata_dir, items, segments)
    n_sample = sum(1 for i in items if i["kind"] == "sample")
    n_hours = sum(1 for i in items if i["kind"] == "hour")
    print(f"{n_sample} sample clip(s) for {len({i['species_key'] for i in items if i['kind'] == 'sample'})} species, "
          f"{n_hours} hour check(s), {len(items) - n_sample - n_hours} find(s). Marks go to {review.path}")
    server = ThreadingHTTPServer(("127.0.0.1", args.port), make_handler(review))
    print(f"Open http://127.0.0.1:{args.port}/ (Ctrl+C to stop)", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    return 0


# --- applying ----------------------------------------------------------------

def fit_logistic(xs: List[float], ys: List[int], ridge: float = 0.1) -> Tuple[float, float]:
    """Intercept and slope of P(right) = 1 / (1 + exp(-(a + b x))), Newton's method."""
    a = b = 0.0
    for _ in range(100):
        ga = gb = haa = hab = hbb = 0.0
        for x, y in zip(xs, ys):
            p = 1 / (1 + math.exp(-max(-30.0, min(30.0, a + b * x))))
            w = p * (1 - p)
            ga += y - p
            gb += (y - p) * x
            haa += w
            hab += w * x
            hbb += w * x * x
        gb -= ridge * b
        hbb += ridge
        det = haa * hbb - hab * hab
        if det <= 1e-12:
            break
        da = (hbb * ga - hab * gb) / det
        db = (haa * gb - hab * ga) / det
        a, b = a + da, b + db
        if abs(da) + abs(db) < 1e-9:
            break
    return a, b


def logit(p: float) -> float:
    p = min(max(p, 1e-4), 1 - 1e-4)
    return math.log(p / (1 - p))


MIN_SUPPORT = 5     # checks at or above a fitted cut-off needed to trust it
MIN_AT_USUAL = 10   # checks at or above the usual cut-off needed to judge it

# Statuses in species_thresholds.csv. Only "counting" sets a threshold, and only those
# species count in session summaries; the others keep the usual import cut-off.
COUNTING, TOO_FEW, UNCLEAR, NOT_RELIABLE = "counting", "too_few_checks", "unclear", "not_reliable"


def site_of(segment_id: str) -> str:
    """Segment IDs are <site_id>_<YYYYMMDD>_<HHMM>."""
    return segment_id.rsplit("_", 2)[0]


def right_at_or_above(obs: List[Tuple[float, bool]], cut: float) -> Tuple[int, int]:
    """(checks, right checks) with a score at or above cut."""
    above = [right for conf, right in obs if conf >= cut]
    return len(above), sum(above)


def species_threshold(obs: List[Tuple[float, bool]], target: float, min_reviews: int, places: int,
                      min_places: int, usual: float) -> Tuple[Optional[float], str, str]:
    """(threshold, status, why) for one species from its right/wrong sample checks.

    A threshold is set only when the checks clearly support one: all of them right, a
    logistic fit whose cut-off the checks above it agree with (Wood & Kahl 2024), or
    the usual cut-off right `target` of the time. Anything unclear keeps the usual
    cut-off (threshold None). Nothing is hidden from here; write 1.00 by hand for that.
    """
    n, n_right = len(obs), sum(1 for _, right in obs if right)
    if n < min_reviews or places < min_places:
        need = ([f"{n} of {min_reviews} checks"] if n < min_reviews else []) + \
               ([f"{places} of {min_places} places"] if places < min_places else [])
        return None, TOO_FEW, ", ".join(need)
    scores = [conf for conf, _ in obs]
    if n_right == n:
        return min(scores), COUNTING, "all checks right"
    if n_right:
        a, b = fit_logistic([logit(c) for c in scores], [int(r) for _, r in obs])
        if b > 0:
            z = max(-30.0, min(30.0, (logit(target) - a) / b))
            cut = math.ceil(max(min(scores), 1 / (1 + math.exp(-z))) * 100) / 100
            m, k = right_at_or_above(obs, cut)
            if cut <= max(scores) and m >= MIN_SUPPORT and k / m >= target:
                return cut, COUNTING, f"logistic; {k} of {m} checks right at or above it"
    m, k = right_at_or_above(obs, usual)
    if m < MIN_AT_USUAL:
        return None, UNCLEAR, f"only {m} checks at or above the usual cut-off {usual:.2f} (need {MIN_AT_USUAL})"
    if k / m >= target:
        return usual, COUNTING, f"usual cut-off: {k} of {m} checks right at or above {usual:.2f}"
    return None, NOT_RELIABLE, f"{k} of {m} checks right at or above the usual cut-off {usual:.2f}"


def cmd_apply(args) -> int:
    metadata_dir = require_metadata_dir(args.metadata_dir)
    reviews_path = metadata_dir / REVIEWS
    if not reviews_path.exists():
        print(f"No checks yet ({reviews_path} does not exist).", file=sys.stderr)
        return 2
    _, reviews = read_csv(reviews_path)
    listeners_path = metadata_dir / LISTENER_CHECKS
    if listeners_path.exists():
        # decided by listeners on the website (listener_checks.py import); a mark of Tom's on the same clip wins
        _, listener_rows = read_csv(listeners_path)
        own = {r["item_id"] for r in reviews}
        extra = [r for r in listener_rows if r["item_id"] not in own and r.get("verdict") in STATUS]
        reviews = reviews + extra
        print(f"Listener checks: {len(extra)} decided clip(s) from {LISTENER_CHECKS}.")
    det_path = metadata_dir / "birdnet_detections.csv"
    header, rows = read_csv(det_path)

    # 1. review_status: a check of one detection wins over a check of the hour.
    det_verdict, hour_verdict = {}, {}
    for r in reviews:
        key = species_key(r["common_name"], r["scientific_name"])
        if r["kind"] in ("sample", "find"):
            det_verdict[(r["segment_id"], key, int(round(float(r["start_sec"]) * 10)))] = r["verdict"]
        else:
            hour_verdict[(r["segment_id"], key)] = r["verdict"]
    changes: Counter = Counter()
    for row in rows:
        key = species_key(row["common_name"], row["scientific_name"])
        verdict = det_verdict.get((row["segment_id"], key, int(round(float(row["start_sec"] or 0) * 10))))
        if verdict not in STATUS:
            verdict = hour_verdict.get((row["segment_id"], key))
        if verdict in STATUS and row.get("review_status") != STATUS[verdict]:
            row["review_status"] = STATUS[verdict]
            changes[STATUS[verdict]] += 1

    # 2. species thresholds from the sample checks.
    usual_by_group: Dict[str, float] = {}
    for spec in args.group_min_confidence:
        group, _, value = spec.partition("=")
        try:
            usual_by_group[group.strip().lower()] = float(value)
        except ValueError:
            print(f"--group-min-confidence expects GROUP=VALUE, e.g. Amphibia=0.5 (got {spec!r})", file=sys.stderr)
            return 2
    obs: Dict[str, List[Tuple[float, bool]]] = defaultdict(list)
    places: Dict[str, set] = defaultdict(set)
    names: Dict[str, Tuple[str, str, str]] = {}
    for r in reviews:
        if r["kind"] == "sample" and r["verdict"] in STATUS:
            key = species_key(r["common_name"], r["scientific_name"])
            obs[key].append((float(r["confidence"]), r["verdict"] == "right"))
            places[key].add(site_of(r["segment_id"]))
            names[key] = (r["scientific_name"], r["common_name"], r.get("taxon_group", ""))
    today = datetime.now().date().isoformat()
    threshold_rows = []
    print(f"Species thresholds (BirdNET right {args.target:.0%} of the time; "
          f"{args.min_reviews} checks from {args.min_places} places needed):")
    for key in sorted(obs, key=lambda k: names[k][1]):
        scientific, common, group = names[key]
        usual = usual_by_group.get(group.strip().lower(), args.min_confidence)
        threshold, status, why = species_threshold(obs[key], args.target, args.min_reviews, len(places[key]),
                                                   args.min_places, usual)
        n_right = sum(1 for _, right in obs[key] if right)
        shown = f"{threshold:.2f}" if threshold is not None else "-"
        print(f"  {common[:30]:30s} {n_right:3d}/{len(obs[key]):<3d} right  {len(places[key])} place(s)  "
              f"{shown:>4s}  {status} ({why})")
        threshold_rows.append({
            "scientific_name": scientific, "common_name": common, "taxon_group": group,
            "threshold": "" if threshold is None else f"{threshold:.2f}", "status": status,
            "target_precision": f"{args.target:.2f}", "method": why, "n_reviewed": str(len(obs[key])),
            "n_right": str(n_right), "n_places": str(len(places[key])), "updated": today})
    if not threshold_rows:
        print("  none yet (no species-sample checks)")

    statuses = Counter(r["status"] for r in threshold_rows)
    mode = "DRY RUN - nothing written" if args.dry_run else "Written"
    print(f"\n{mode}: review_status {dict(changes) or 'unchanged'} in {det_path.name}; "
          f"{statuses[COUNTING]} species counting, {len(threshold_rows) - statuses[COUNTING]} keep the usual "
          f"cut-off ({', '.join(f'{v} {k}' for k, v in sorted(statuses.items()) if k != COUNTING) or 'none'}) "
          f"in {THRESHOLDS}")
    if not args.dry_run:
        if changes:
            write_csv_atomic(det_path, header, rows)
        if threshold_rows:
            write_csv_atomic(metadata_dir / THRESHOLDS, THRESHOLD_FIELDS, threshold_rows)
        print("Next: re-import with --species-thresholds to use the thresholds, then validate and build.")
    return 0


# --- page --------------------------------------------------------------------

PAGE = r"""<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>BirdNET check</title><link rel="icon" href="data:,">
<style>
:root{--bg:#fafaf7;--fg:#1d1d1b;--muted:#6b6b66;--line:#deded8;--card:#fff;--cur:#1f5f8b;--ok:#2e7d32;--bad:#c62828;--unsure:#a35f00}
@media (prefers-color-scheme:dark){:root{--bg:#161615;--fg:#ecece8;--muted:#a3a39c;--line:#34342f;--card:#1f1f1d;--cur:#7fb6dd;--ok:#66bb6a;--bad:#ef5350;--unsure:#ffb74d}}
*{box-sizing:border-box} body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.45 system-ui,sans-serif}
main{max-width:1180px;margin:0 auto;padding:0 16px 40px}
header{position:sticky;top:0;z-index:3;background:var(--bg);border-bottom:1px solid var(--line);padding:10px 0}
h1{font-size:18px;margin:0 0 6px} .muted{color:var(--muted)} .small{font-size:13px}
.tabs{display:flex;gap:6px;flex-wrap:wrap;align-items:center}
button{font:inherit;border:1px solid var(--line);background:var(--card);color:var(--fg);border-radius:6px;padding:3px 10px;cursor:pointer}
button.tab.on{background:var(--fg);color:var(--bg)}
.group{margin-top:18px} .group h2{font-size:16px;margin:0 0 6px} .group h2 i{font-weight:normal;color:var(--muted)}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(280px,1fr));gap:10px}
.clip{background:var(--card);border:2px solid var(--line);border-radius:8px;padding:6px}
.clip.cur{border-color:var(--cur)} .clip.right{border-color:var(--ok)} .clip.wrong{border-color:var(--bad)} .clip.unsure{border-color:var(--unsure)}
.spec{position:relative;background:#000;border-radius:4px;overflow:hidden;aspect-ratio:16/5}
.spec img{width:100%;height:100%;display:block;object-fit:fill}
.win{position:absolute;top:0;bottom:0;border-left:1px dashed #fff;border-right:1px dashed #fff}
.head{position:absolute;top:0;bottom:0;width:2px;background:#fff;display:none;pointer-events:none}
.spec{cursor:pointer} button.play{min-width:64px}
.btns{display:flex;gap:6px;margin-top:6px}
.btns button.right.on{background:var(--ok);border-color:var(--ok);color:#fff}
.btns button.wrong.on{background:var(--bad);border-color:var(--bad);color:#fff}
.btns button.unsure.on{background:var(--unsure);border-color:var(--unsure);color:#fff}
#status.err{color:var(--bad);font-weight:600}
kbd{border:1px solid var(--line);border-radius:4px;padding:0 4px;font-size:12px}
</style></head><body><main>
<header>
<h1>BirdNET check</h1>
<div class="tabs"><button class="tab" data-tab="sample">Species sample</button><button class="tab" data-tab="hours">Hour check</button><button class="tab" data-tab="finds">Finds</button>
<label class="small"><input type="checkbox" id="autoplay" checked> play next automatically</label>
<span class="small muted" id="progress"></span> <span class="small" id="status"></span></div>
<div class="small muted" id="help" style="margin-top:4px"></div>
</header>
<div id="list"></div>
<script>
const HELP = {
  sample: "Is this species calling between the dashed lines? Scores are hidden on purpose.",
  hours: "Is this species really in this hour? One check per species and hour; right shows it, wrong hides it.",
  finds: "Is this species really calling here? BirdNET's best calls of species not on the site at this place yet, mammals and insects too. Right adds the call to the site, checked by ear; wrong leaves it out.",
};
const TAB_NAMES = {sample: "Species sample", hours: "Hour check", finds: "Finds"};
const KEYS = " Keys: <kbd>space</kbd> play/pause, <kbd>1</kbd> right, <kbd>2</kbd> wrong, <kbd>3</kbd> unsure, <kbd>&darr;</kbd>/<kbd>&uarr;</kbd> next/previous.";
let D = null, verdicts = {}, tab = "sample", order = [], cur = -1;
const started = Date.now(); let markedNow = 0;
const $ = (s, el = document) => el.querySelector(s);
function esc(s) { return String(s).replace(/[&<>"]/g, c => ({"&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;"}[c])); }

function render() {
  document.querySelectorAll(".tab").forEach(b => { b.classList.toggle("on", b.dataset.tab === tab);
    const n = (D[b.dataset.tab] || []).length; b.textContent = TAB_NAMES[b.dataset.tab] + ` (${n})`; b.hidden = !n && b.dataset.tab === "finds"; });
  $("#help").innerHTML = esc(HELP[tab]) + KEYS;
  const items = D[tab], list = $("#list"); list.innerHTML = "";
  if (!items.length) { list.innerHTML = `<p class="muted">Nothing here.${tab === "hours" ? " No published hours yet (or start with --hours)." : ""}</p>`; }
  const groups = new Map();
  for (const it of items) { const g = tab === "sample" ? it.species_key : tab === "finds" ? it.site + "|" + it.species_key + "|" + it.note : it.segment_id; if (!groups.has(g)) groups.set(g, []); groups.get(g).push(it); }
  order = [];
  for (const [g, its] of groups) {
    const div = document.createElement("div"); div.className = "group";
    const f = its[0];
    div.innerHTML = tab === "sample" ? `<h2>${esc(f.common)} <i>${esc(f.scientific)}</i> <span class="small muted" data-count></span></h2>`
                  : tab === "finds" ? `<h2>${esc(f.common)} <i>${esc(f.scientific)}</i> · ${esc(f.site)} <span class="small muted">${esc(f.note)}</span> <span class="small muted" data-count></span></h2>`
                                     : `<h2>${esc(f.site)} · ${esc(f.hour)} <span class="small muted" data-count></span></h2>`;
    const grid = document.createElement("div"); grid.className = "grid";
    for (const it of its) {
      const el = document.createElement("div"); el.className = "clip"; el.dataset.id = it.id;
      const label = tab !== "hours" ? `${esc(it.site)} · ${esc(it.time)}` : `<b>${esc(it.common)}</b> · ${it.count}× this hour`;
      el.innerHTML = `<div class="spec"><img loading="lazy" src="/clip/${it.clip}.jpg" alt=""><span class="win" style="left:${it.win_from * 100}%;width:${(it.win_to - it.win_from) * 100}%"></span><span class="head"></span></div>
        <div class="small muted" style="margin-top:4px">${label}</div>
        <div class="btns"><button class="play">&#9654; play</button><button class="right">right</button><button class="wrong">wrong</button><button class="unsure">unsure</button></div>`;
      for (const v of ["right", "wrong", "unsure"]) $("button." + v, el).onclick = () => { select(order.indexOf(it.id), false); mark(it.id, v); };
      $("button.play", el).onclick = () => { select(order.indexOf(it.id), false); toggle(it.id); };
      $(".spec", el).onclick = e => { const r = e.currentTarget.getBoundingClientRect(); select(order.indexOf(it.id), false); play(it.id, (e.clientX - r.left) / r.width); };
      grid.append(el); order.push(it.id);
    }
    div.append(grid); list.append(div);
  }
  order.forEach(paint);  // after the cards are on the page, so checked ones show their colour
  counts(); cur = -1; select(order.findIndex(id => !verdicts[id]), false, false);
}
function card(id) { return document.querySelector(`.clip[data-id="${CSS.escape(id)}"]`); }
function paint(id) {
  const el = card(id); if (!el) return; const v = verdicts[id];
  el.classList.remove("right", "wrong", "unsure"); if (v) el.classList.add(v);
  el.querySelectorAll(".btns button").forEach(b => b.classList.toggle("on", b.className.split(" ")[0] === v));
}
function counts() {
  const items = D[tab], done = items.filter(i => verdicts[i.id]).length;
  const mins = (Date.now() - started) / 60000;
  $("#progress").textContent = `${done} of ${items.length} checked` + (markedNow ? ` · ${markedNow} this session in ${mins.toFixed(0)} min` : "");
  document.querySelectorAll(".group").forEach(g => { const ids = [...g.querySelectorAll(".clip")].map(c => c.dataset.id);
    $("[data-count]", g).textContent = `${ids.filter(id => verdicts[id]).length}/${ids.length}`; });
}
function select(i, autoplay, scroll = true) {
  if (i < 0 || i >= order.length) return;
  if (cur >= 0 && card(order[cur])) card(order[cur]).classList.remove("cur");
  cur = i; const el = card(order[cur]); el.classList.add("cur");
  if (scroll) el.scrollIntoView({block: "center", behavior: "smooth"});
  if (autoplay) play(order[cur], 0);
}
// One shared player: browsers refuse to create more than a few dozen media players per page.
const player = new Audio(); player.preload = "auto"; let playing = null;
const itemById = id => D[tab].find(i => i.id === id);
function play(id, fraction) {
  const it = itemById(id); if (!it) return;
  if (playing !== id) { setButtons(playing, false); playing = id; player.src = `/clip/${it.clip}.mp3`; }
  const seek = () => { if (fraction != null && player.duration) player.currentTime = fraction * player.duration; player.play().catch(err => status("could not play: " + err.message, true)); };
  if (player.readyState >= 1) seek(); else player.addEventListener("loadedmetadata", seek, {once: true});
}
function toggle(id) { if (playing === id && !player.paused) player.pause(); else play(id, playing === id ? null : 0); }
function setButtons(id, on) { const el = id && card(id); if (!el) return; $("button.play", el).innerHTML = on ? "&#10074;&#10074; pause" : "&#9654; play"; $(".head", el).style.display = on ? "block" : "none"; }
player.addEventListener("play", () => setButtons(playing, true));
player.addEventListener("pause", () => setButtons(playing, false));
player.addEventListener("ended", () => setButtons(playing, false));
player.addEventListener("error", () => status("could not load this clip", true));
(function head() { const el = playing && card(playing);
  if (el && player.duration) $(".head", el).style.left = (100 * player.currentTime / player.duration) + "%";
  requestAnimationFrame(head); })();
function status(text, err) { $("#status").textContent = text; $("#status").className = err ? "small err" : "small muted"; }
async function mark(id, v) {
  const next = verdicts[id] === v ? "" : v;
  try {
    const r = await fetch("/api/verdict", {method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify({id, verdict: next})});
    if (!r.ok) throw new Error(r.status);
    if (next) { verdicts[id] = next; markedNow++; } else delete verdicts[id];
    status("saved");
  } catch (e) { status("NOT SAVED - is the server still running?", true); return; }
  paint(id); counts();
  if (next) { const n = order.findIndex((x, j) => j > cur && !verdicts[x]); if (n >= 0) select(n, $("#autoplay").checked); }
}
document.addEventListener("keydown", e => {
  if (!D || e.target.closest("input,select,textarea") || e.ctrlKey || e.metaKey || e.altKey) return;
  const id = order[cur];
  if (e.key === " ") { e.preventDefault(); if (id) toggle(id); }
  else if (e.key === "1" && id) mark(id, "right");
  else if (e.key === "2" && id) mark(id, "wrong");
  else if (e.key === "3" && id) mark(id, "unsure");
  else if (e.key === "ArrowDown" || e.key === "j") { e.preventDefault(); select(cur + 1, false); }
  else if (e.key === "ArrowUp" || e.key === "k") { e.preventDefault(); select(cur - 1, false); }
});
document.querySelectorAll(".tab").forEach(b => b.onclick = () => { player.pause(); playing = null; tab = b.dataset.tab; render(); });
fetch("/api/items").then(r => r.json()).then(d => { D = d; verdicts = d.verdicts; if (!D.sample.length) tab = D.finds.length ? "finds" : D.hours.length ? "hours" : tab; render(); });
</script></main></body></html>
"""


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Check BirdNET detections by ear; turn the checks into review statuses and thresholds.",
        epilog=__doc__.split("\n", 1)[1], formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest="command", required=True)

    serve = sub.add_parser("serve", help="start the listening page")
    serve.add_argument("--archive-root", required=True, type=Path)
    serve.add_argument("--metadata-dir", default=default_metadata_dir())
    serve.add_argument("--results", action="append", default=[],
                       help=f"BirdNET result folder(s) (default: <archive-root>/{RESULTS_DIR}); the species "
                            "sample takes the calls import_birdnet.py would import")
    serve.add_argument("--only", help="one site_id or session_id")
    serve.add_argument("--top", type=int, default=0, help="only the N species with the most detections")
    serve.add_argument("--species", action="append", default=[], help="only this species (scientific or common name)")
    serve.add_argument("--per-species", type=int, default=30, help="sample clips per species (default 30)")
    serve.add_argument("--min-conf", type=float, default=0.25, help="lowest score to sample (default 0.25)")
    serve.add_argument("--hours", nargs="+", default=[], help="segment IDs for the hour check (default: published)")
    serve.add_argument("--no-hours", action="store_true", help="species sample only, no hour check")
    serve.add_argument("--finds", action="store_true",
                       help="only finds: species in the published audio that the site does not show at that place "
                            "yet, from <archive-root>/birdnet_allgroups (or --results), plausible by BirdNET's "
                            "location model")
    serve.add_argument("--min-likely", type=float, default=0.02,
                       help="finds: lowest location-model probability for the week (default 0.02)")
    serve.add_argument("--find-min-best", type=float, default=0.5,
                       help="finds: a call at least this sure (default 0.5; mammals and reptiles any)")
    serve.add_argument("--per-find", type=int, default=3, help="finds: clips per species and place (default 3)")
    serve.add_argument("--recheck", action="append", default=[], metavar="SPECIES",
                       help="only the clips of this species already checked, with their marks, to listen again; "
                            "repeatable")
    serve.add_argument("--all-audio", action="store_true",
                       help="finds with --species: unpublished hours too (for Tom's own checks)")
    serve.add_argument("--interesting", action="store_true",
                       help="finds: only mammals and reptiles, sensitive species and Tom's watch list "
                            "(scripts/watch_species.csv)")
    serve.add_argument("--published-only", action="store_true",
                       help="sample only the published audio, leaving out sensitive and out-of-range species "
                            "(for clips listeners may check later, e.g. an answer key)")
    serve.add_argument("--seed", default="soundscape-atlas", help="random seed for the sample")
    serve.add_argument("--port", type=int, default=8765)

    apply = sub.add_parser("apply", help="write review_status and species thresholds")
    apply.add_argument("--metadata-dir", default=default_metadata_dir())
    apply.add_argument("--target", type=float, default=0.9, help="share of detections that must be right (default 0.9)")
    apply.add_argument("--min-reviews", type=int, default=30, help="right/wrong checks needed per species (default 30)")
    apply.add_argument("--min-places", type=int, default=2, help="places those checks must come from (default 2)")
    apply.add_argument("--min-confidence", type=float, default=0.75,
                       help="the usual cut-off, as given to import_birdnet.py (default 0.75)")
    apply.add_argument("--group-min-confidence", action="append", default=[], metavar="GROUP=VALUE",
                       help="the usual cut-off for one taxon group, as at import, e.g. Amphibia=0.5; repeatable")
    apply.add_argument("--dry-run", action="store_true")

    args = parser.parse_args()
    return cmd_serve(args) if args.command == "serve" else cmd_apply(args)


if __name__ == "__main__":
    raise SystemExit(main())
