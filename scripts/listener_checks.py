#!/usr/bin/env python3
"""Checks by listeners on the website: the clips they are offered, Tom's answer
key, and turning their votes into checks that review_birdnet.py apply uses.

  queue   pick the clips listeners may check: BirdNET's raw detections in the
          published audio only (inside each session's public window), about
          --per-species per species, spread over the scores and the places, as
          review_birdnet.py serve picks them (same seed, so Tom's answer-key
          clips are among them). Species on the sensitive or out-of-range lists
          are left out, and so are species BirdNET was never at least
          --min-best sure of. A species BirdNET never reached the usual import
          cut-off for is a "possible species". Writes:
            website/api/checks.json            public; BirdNET's scores are
                                               left out on purpose
            <metadata>/check_items.csv         the same clips with their scores
  key     print SQL that loads Tom's answer key (his right/wrong marks from
          review_birdnet.py on clips in the queue) into the D1 check_key table:
            python3 scripts/listener_checks.py key > /tmp/key.sql
            wrangler d1 execute soundscape-comments --remote --file /tmp/key.sql
  import  read the listeners' votes (JSON from /api/admin/checks, saved while
          signed in as an administrator) and write <metadata>/listener_checks.csv:
          a listener's votes count once they have answered --min-key answer-key
          clips and agreed with Tom on at least --min-agreement of them, each
          weighted by that agreement; a clip is decided when --min-votes such
          votes lean at least two to one. review_birdnet.py apply then uses the
          decided clips like Tom's own marks (his mark wins on the same clip).

Examples:
  python3 scripts/listener_checks.py queue --archive-root /media/USER/archive/soundscape_atlas \\
      --group-min-confidence Amphibia=0.5
  python3 scripts/listener_checks.py import --votes ~/Downloads/checks.json
"""

from __future__ import annotations

import argparse
import json
import sys
from collections import Counter, defaultdict
from datetime import datetime
from pathlib import Path
from typing import Dict, List

sys.dont_write_bytecode = True  # keep scripts/ free of __pycache__
from ingest_recordings import default_metadata_dir, read_csv, require_metadata_dir, write_csv_atomic  # noqa: E402
from review_birdnet import (  # noqa: E402
    LISTENER_CHECKS, PAD, REVIEW_FIELDS, REVIEWS, STATUS, OutOfRangeList, SensitiveList, chooser_for,
    collect_detections, make_item, pick_sample, public_parts,
)
from import_birdnet import RESULTS_DIR  # noqa: E402

HERE = Path(__file__).resolve().parent
QUEUE = HERE.parent / "website" / "api" / "checks.json"
CHECK_ITEMS = "check_items.csv"
CHECK_ITEM_FIELDS = ["item_id", "segment_id", "scientific_name", "common_name", "taxon_group",
                     "start_sec", "end_sec", "confidence", "possible"]
LISTENER_FIELDS = REVIEW_FIELDS + ["n_votes", "share_right"]
KEY_VERDICTS = ("right", "wrong")


def usual_cutoffs(specs: List[str]) -> Dict[str, float]:
    cutoffs = {}
    for spec in specs:
        group, _, value = spec.partition("=")
        try:
            cutoffs[group.strip().lower()] = float(value)
        except ValueError:
            raise SystemExit(f"--group-min-confidence expects GROUP=VALUE, e.g. Amphibia=0.5 (got {spec!r})")
    return cutoffs


# --- queue -----------------------------------------------------------------------

def cmd_queue(args) -> int:
    metadata_dir = require_metadata_dir(args.metadata_dir)
    _, seg_rows = read_csv(metadata_dir / "segments.csv")
    _, site_rows = read_csv(metadata_dir / "sites.csv")
    segments = {row["segment_id"]: row for row in seg_rows}
    sites = {row["site_id"]: row for row in site_rows}
    allowed = public_parts(metadata_dir, segments)
    skip = OutOfRangeList(HERE / "out_of_range_species.csv", sites)  # where each species does not live
    sensitive = SensitiveList(HERE / "sensitive_species.csv", sites)  # where each list applies
    results = [Path(p).expanduser() for p in args.results] or [args.archive_root / RESULTS_DIR]
    by_species = collect_detections(results, segments, None, args.min_conf, allowed, skip, chooser_for(results),
                                    sensitive)
    cutoffs = usual_cutoffs(args.group_min_confidence)

    possible: Dict[str, bool] = {}
    for key, dets in by_species.items():
        best = max(d["confidence"] for d in dets)
        if best >= args.min_best:
            possible[key] = best < cutoffs.get((dets[0]["group"] or "").strip().lower(), args.min_confidence)
    picks = pick_sample({k: by_species[k] for k in possible}, segments, 0, [], args.per_species, args.seed)

    species_keys = sorted(possible, key=lambda k: by_species[k][0]["common"].lower())
    index = {key: i for i, key in enumerate(species_keys)}
    per_species: Counter = Counter()
    items, private = [], []
    for d in sorted(picks, key=lambda d: (index[make_item("sample", d, segments, sites)["species_key"]],
                                          d["segment_id"], d["start"])):
        item = make_item("sample", d, segments, sites)
        lo, hi = allowed[d["segment_id"]]
        items.append({
            "id": item["id"], "species": index[item["species_key"]], "segment_id": d["segment_id"],
            # seconds into the segment's public audio (its public_url in data.json)
            "clip_from": round(max(lo, d["start"] - PAD) - lo, 2), "clip_to": round(min(hi, d["end"] + PAD) - lo, 2),
            "call_from": round(d["start"] - lo, 2), "call_to": round(d["end"] - lo, 2),
        })
        per_species[item["species_key"]] += 1
        private.append({
            "item_id": item["id"], "segment_id": d["segment_id"], "scientific_name": d["scientific"],
            "common_name": d["common"], "taxon_group": d["group"], "start_sec": f"{d['start']:.2f}",
            "end_sec": f"{d['end']:.2f}", "confidence": f"{d['confidence']:.4f}",
            "possible": "true" if possible[item["species_key"]] else "false"})
    species = [{"key": k, "name": by_species[k][0]["common"], "scientific": by_species[k][0]["scientific"],
                "group": by_species[k][0]["group"], "possible": possible[k], "clips": per_species[k]}
               for k in species_keys]
    queue = {"format": 1, "built": datetime.now().isoformat(timespec="seconds"),
             "note": "Clips for listeners to check. BirdNET's scores are left out on purpose.",
             "species": species, "items": items}

    n_possible = sum(1 for s in species if s["possible"])
    print(f"{len(items)} clips of {len(species)} species ({n_possible} possible species) "
          f"from {len({i['segment_id'] for i in items})} published hours; "
          f"{len(sensitive)} sensitive names left out where their list applies, {len(skip)} out-of-range names.")
    if args.dry_run:
        print("DRY RUN - nothing written")
        return 0
    output = Path(args.output).expanduser()
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(queue, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
    write_csv_atomic(metadata_dir / CHECK_ITEMS, CHECK_ITEM_FIELDS, private)
    print(f"Written: {output} ({output.stat().st_size // 1024} KiB) and {metadata_dir / CHECK_ITEMS}")
    return 0


# --- answer key ------------------------------------------------------------------

def answer_key(metadata_dir: Path) -> Dict[str, str]:
    """Tom's right/wrong marks on sample clips, by item ID."""
    path = metadata_dir / REVIEWS
    if not path.exists():
        return {}
    _, rows = read_csv(path)
    return {r["item_id"]: r["verdict"] for r in rows if r["kind"] == "sample" and r["verdict"] in KEY_VERDICTS}


def sql_text(value: str) -> str:
    return "'" + value.replace("'", "''") + "'"


def cmd_key(args) -> int:
    metadata_dir = require_metadata_dir(args.metadata_dir)
    queue = json.loads(Path(args.queue).expanduser().read_text(encoding="utf-8"))
    in_queue = {item["id"] for item in queue["items"]}
    key = {item_id: verdict for item_id, verdict in answer_key(metadata_dir).items() if item_id in in_queue}
    lines = ["-- Tom's answer key for listener checks (listener_checks.py key).",
             "CREATE TABLE IF NOT EXISTS check_key (item_id TEXT PRIMARY KEY, verdict TEXT NOT NULL);",
             "DELETE FROM check_key;"]
    rows = sorted(key.items())
    for start in range(0, len(rows), 100):
        values = ",\n  ".join(f"({sql_text(i)}, {sql_text(v)})" for i, v in rows[start:start + 100])
        lines.append(f"INSERT INTO check_key (item_id, verdict) VALUES\n  {values};")
    print("\n".join(lines))
    counts = Counter(key.values())
    print(f"-- {len(key)} answer-key clips ({counts['right']} right, {counts['wrong']} wrong) "
          f"of {len(in_queue)} in the queue", file=sys.stderr)
    return 0


# --- import votes ------------------------------------------------------------------

def cmd_import(args) -> int:
    metadata_dir = require_metadata_dir(args.metadata_dir)
    data = json.loads(Path(args.votes).expanduser().read_text(encoding="utf-8"))
    votes = data["votes"] if isinstance(data, dict) else data
    items_path = metadata_dir / CHECK_ITEMS
    if not items_path.exists():
        print(f"{items_path} not found: run the queue command first.", file=sys.stderr)
        return 2
    _, item_rows = read_csv(items_path)
    items = {r["item_id"]: r for r in item_rows}
    key = answer_key(metadata_dir)

    # 1. how far each listener agrees with Tom on the answer-key clips
    answered: Counter = Counter()
    matched: Counter = Counter()
    for v in votes:
        if v["item_id"] in key and v["verdict"] in KEY_VERDICTS:
            answered[v["user_name"]] += 1
            matched[v["user_name"]] += v["verdict"] == key[v["item_id"]]
    weight = {}
    print(f"Listeners (votes count after {args.min_key} answer-key clips with "
          f"{args.min_agreement:.0%} agreement):")
    for user in sorted({v["user_name"] for v in votes}, key=str.lower):
        n, k = answered[user], matched[user]
        counts = n >= args.min_key and k / n >= args.min_agreement
        if counts:
            weight[user] = (k + 1) / (n + 2)
        state = f"counts, weight {weight[user]:.2f}" if counts else "not yet"
        print(f"  {user[:30]:30s} {sum(1 for v in votes if v['user_name'] == user):5d} votes  "
              f"key {k}/{n}  {state}")

    # 2. each clip's verdict from the votes that count
    by_item: Dict[str, List[dict]] = defaultdict(list)
    for v in votes:
        if v["user_name"] in weight and v["verdict"] in KEY_VERDICTS and v["item_id"] in items \
                and v["item_id"] not in key:
            by_item[v["item_id"]].append(v)
    rows, outcome = [], Counter()
    for item_id, item_votes in sorted(by_item.items()):
        w_right = sum(weight[v["user_name"]] for v in item_votes if v["verdict"] == "right")
        w_wrong = sum(weight[v["user_name"]] for v in item_votes if v["verdict"] == "wrong")
        share = w_right / (w_right + w_wrong)
        if len(item_votes) < args.min_votes:
            outcome["too few votes"] += 1
            continue
        verdict = "right" if share >= 2 / 3 else "wrong" if share <= 1 / 3 else ""
        if not verdict:
            outcome["no agreement"] += 1
            continue
        outcome[verdict] += 1
        item = items[item_id]
        rows.append({
            "item_id": item_id, "kind": "sample", "segment_id": item["segment_id"],
            "scientific_name": item["scientific_name"], "common_name": item["common_name"],
            "taxon_group": item["taxon_group"], "start_sec": item["start_sec"], "end_sec": item["end_sec"],
            "confidence": item["confidence"], "verdict": verdict,
            "reviewed_at": max(v["created_at"] for v in item_votes)[:19],
            "n_votes": str(len(item_votes)), "share_right": f"{share:.2f}"})
    print(f"\nClips: {dict(outcome) or 'none voted on yet'}")
    if args.dry_run:
        print("DRY RUN - nothing written")
        return 0
    write_csv_atomic(metadata_dir / LISTENER_CHECKS, LISTENER_FIELDS, rows)
    print(f"Written: {len(rows)} decided clip(s) to {metadata_dir / LISTENER_CHECKS}. "
          "Next: review_birdnet.py apply (it reads them).")
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="Listener checks: the clip queue, the answer key, the votes.",
                                     epilog=__doc__.split("\n", 1)[1],
                                     formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest="command", required=True)

    queue = sub.add_parser("queue", help="pick the clips listeners may check")
    queue.add_argument("--archive-root", required=True, type=Path)
    queue.add_argument("--metadata-dir", default=default_metadata_dir())
    queue.add_argument("--results", action="append", default=[],
                       help=f"BirdNET result folder(s) (default: <archive-root>/{RESULTS_DIR}); only the calls "
                            "import_birdnet.py would import")
    queue.add_argument("--per-species", type=int, default=32, help="clips per species (default 32)")
    queue.add_argument("--min-conf", type=float, default=0.25, help="lowest score to offer (default 0.25)")
    queue.add_argument("--min-best", type=float, default=0.5,
                       help="leave out species BirdNET was never this sure of (default 0.5)")
    queue.add_argument("--min-confidence", type=float, default=0.75,
                       help="the usual import cut-off; species never reaching it are possible species (default 0.75)")
    queue.add_argument("--group-min-confidence", action="append", default=[], metavar="GROUP=VALUE",
                       help="the usual cut-off for one taxon group, as at import, e.g. Amphibia=0.5")
    queue.add_argument("--seed", default="soundscape-atlas", help="as review_birdnet.py serve (default the same)")
    queue.add_argument("--output", default=str(QUEUE), help=f"the public queue (default {QUEUE})")
    queue.add_argument("--dry-run", action="store_true")

    key = sub.add_parser("key", help="print SQL loading Tom's answer key into D1")
    key.add_argument("--metadata-dir", default=default_metadata_dir())
    key.add_argument("--queue", default=str(QUEUE), help=f"the public queue (default {QUEUE})")

    imp = sub.add_parser("import", help="turn listeners' votes into listener_checks.csv")
    imp.add_argument("--votes", required=True, help="JSON from /api/admin/checks")
    imp.add_argument("--metadata-dir", default=default_metadata_dir())
    imp.add_argument("--min-key", type=int, default=5, help="answer-key clips a listener needs (default 5)")
    imp.add_argument("--min-agreement", type=float, default=0.8,
                     help="share of them that must agree with Tom (default 0.8)")
    imp.add_argument("--min-votes", type=int, default=3, help="votes that count needed per clip (default 3)")
    imp.add_argument("--dry-run", action="store_true")

    args = parser.parse_args()
    return {"queue": cmd_queue, "key": cmd_key, "import": cmd_import}[args.command](args)


if __name__ == "__main__":
    raise SystemExit(main())
