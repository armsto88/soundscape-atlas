#!/usr/bin/env python3
"""Run BirdNET+ V3 on the working WAVs, one recording (session) at a time.

Uses the BirdNET team's birdnet-V3.0-dev checkout (analyze.py and its .venv,
see https://github.com/birdnet-team/birdnet-V3.0-dev).

The listening is the expensive part, so it is done once and keeps everything;
choosing happens at import, where it can change without a new run:

  * All taxon groups are kept by default (birds, frogs, mammals, insects, ...).
    BirdNET has no dingo, for example: dingoes come out as Coyote/Grey Wolf/Dog.
  * The Geomodel (which species occur at the site's latitude/longitude in that
    week) does not delete anything here (--geomodel save, the default). Its list is
    saved next to the results as <SESSION_ID>.geomodel.csv (probability for the
    session's week and the maximum over the year), for the import to use.
    --geomodel filter is the old behaviour: drop out-of-range species in the run.

Output: <results-dir>/<SITE_ID>/<SESSION_ID>.BirdNET.results.csv (default
results-dir: <archive-root>/birdnet_allgroups, where import_birdnet.py,
review_birdnet.py and listener_checks.py look), with a taxon_group column added
(Aves, Amphibia, Mammalia, ...) so the import can treat groups differently.
<archive-root>/birdnet/ holds the runs from before 2 Dec 2026, which kept birds
and frogs only and filtered by location in BirdNET; no script reads those
results any more (review_birdnet.py keeps its clip cache there). Sessions
with an existing result are skipped, so an interrupted run can simply be started
again; --stop-after HH:MM starts no new session after that time of day.

--only takes one or more site_ids/session_ids; sessions run in that order.

Example:
  python3 scripts/run_birdnet.py --archive-root /media/USER/archive/soundscape_atlas \
      --only AU_NSW_BOOMERANG_FALLS --dry-run
"""

from __future__ import annotations

import argparse
import csv
import subprocess
import sys
import tempfile
import time
from collections import defaultdict
from datetime import datetime
from pathlib import Path

sys.dont_write_bytecode = True  # keep scripts/ free of __pycache__
from ingest_recordings import default_metadata_dir, read_csv, require_metadata_dir  # noqa: E402
from import_birdnet import RESULTS_DIR  # noqa: E402

LABELS = "models/BirdNET+_V3.0_Global_12K_Labels.csv"
# Kept in every run so import_birdnet.py can flag voices and noise.
ALWAYS_GROUPS = {"Anthropogenic", "Geophony", "Music"}
ALWAYS_SPECIES = {"Homo sapiens"}
# Run with the .venv python in the birdnet-V3.0-dev checkout: the session's Geomodel list -> CSV.
GEO_HELPER = """
import csv, sys
import birdnet_v3 as bn
lat, lon, week, out = float(sys.argv[1]), float(sys.argv[2]), int(sys.argv[3]), sys.argv[4]
geo = bn.GeoModel()
p_week, p_year = geo.predict(lat, lon, week), geo.predict(lat, lon, 0)
with open(out, "w", newline="", encoding="utf-8") as f:
    w = csv.writer(f)
    w.writerow(["birdnet_id", "scientific_name", "common_name", "taxon_group", "p_week", "p_year", "week"])
    for r in bn.load_labels(bn.DEFAULT_GEO_LABELS):
        i = r["birdnet_id"]
        w.writerow([i, r["scientific_name"], r.get("common_name", ""), r.get("taxon_group", ""),
                    f"{p_week.get(i, 0):.4f}", f"{p_year.get(i, 0):.4f}", week])
"""


def geomodel_week(day: datetime) -> int:
    """BirdNET week: 1-48, four per month."""
    return (day.month - 1) * 4 + min(4, (day.day - 1) // 7 + 1)


def add_taxon_group(path: Path, group_of: dict) -> None:
    """Add a taxon_group column, so the import can treat frogs differently from birds."""
    with path.open(encoding="utf-8", newline="") as handle:
        rows = list(csv.reader(handle))
    if not rows or "taxon_group" in rows[0]:
        return
    sci = rows[0].index("scientific_name")
    rows = [rows[0] + ["taxon_group"]] + [row + [group_of.get(row[sci], "")] for row in rows[1:] if row]
    with path.open("w", encoding="utf-8", newline="") as handle:
        csv.writer(handle).writerows(rows)


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Run BirdNET+ V3 on the working WAVs, per session.",
        epilog=__doc__.split("\n", 1)[1],
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    parser.add_argument("--archive-root", required=True, type=Path)
    parser.add_argument("--metadata-dir", default=default_metadata_dir(),
                        help="metadata folder (default: $SOUNDSCAPE_METADATA_DIR)")
    parser.add_argument("--birdnet-dir", type=Path, default=Path.home() / "birdnet-v3",
                        help="birdnet-V3.0-dev checkout with a .venv (default: ~/birdnet-v3)")
    parser.add_argument("--only", nargs="+", help="site_ids and/or session_ids, run in this order")
    parser.add_argument("--groups", nargs="+", default=["all"],
                        help="taxon groups to report (default: all; e.g. Aves Amphibia Mammalia)")
    parser.add_argument("--geomodel", choices=["save", "filter"], default="save",
                        help="save: keep everything, write <SESSION_ID>.geomodel.csv (default); "
                             "filter: drop out-of-range species in the run (old behaviour)")
    parser.add_argument("--results-dir", type=Path,
                        help=f"where results go (default: <archive-root>/{RESULTS_DIR})")
    parser.add_argument("--stop-after", help="HH:MM: start no new session after this time of day")
    parser.add_argument("--min-conf", type=float, default=0.25,
                        help="lowest score written (default 0.25; filter harder at import)")
    parser.add_argument("--threads", type=int, help="CPU threads (default: all)")
    parser.add_argument("--overwrite", action="store_true", help="re-run sessions that have results")
    parser.add_argument("--dry-run", action="store_true", help="show the plan; run nothing")
    args = parser.parse_args()

    metadata_dir = require_metadata_dir(args.metadata_dir)
    python = args.birdnet_dir / ".venv" / "bin" / "python"
    analyze = args.birdnet_dir / "analyze.py"
    labels_path = args.birdnet_dir / LABELS
    if not python.exists() or not analyze.exists():
        print(f"BirdNET V3 not found in {args.birdnet_dir} (need analyze.py and .venv).", file=sys.stderr)
        return 2

    _, sites = read_csv(metadata_dir / "sites.csv")
    _, sessions = read_csv(metadata_dir / "sessions.csv")
    _, segments = read_csv(metadata_dir / "segments.csv")
    site_by_id = {row["site_id"]: row for row in sites}
    segments_by_session = defaultdict(list)
    for row in segments:
        segments_by_session[row["session_id"]].append(row)

    if args.only:
        order = {key: i for i, key in enumerate(args.only)}
        rank = lambda s: min(order.get(s["session_id"], 1e9), order.get(s["site_id"], 1e9))
        selected = sorted((s for s in sessions if rank(s) < 1e9), key=rank)
    else:
        selected = list(sessions)
    results_dir = args.results_dir or args.archive_root / RESULTS_DIR
    all_groups = "all" in args.groups
    if not selected:
        print(f"No sessions match {args.only!r}.", file=sys.stderr)
        return 2

    species_file = None
    if not args.dry_run:
        if not labels_path.exists():
            print(f"Labels not found: {labels_path} (run analyze.py once to download the model).", file=sys.stderr)
            return 2
        with labels_path.open(encoding="utf-8", newline="") as handle:
            group_of = {r["scientific_name"]: r["taxon_group"] for r in csv.DictReader(handle)}
        if not all_groups:
            keep = sorted(name for name, group in group_of.items()
                          if group in set(args.groups) | ALWAYS_GROUPS or name in ALWAYS_SPECIES)
            species_file = tempfile.NamedTemporaryFile("w", suffix=".txt", delete=False, encoding="utf-8")
            species_file.write("\n".join(keep) + "\n")
            species_file.close()

    plan = []
    for session in selected:
        site = site_by_id.get(session["site_id"])
        if site is None:
            print(f"  skip {session['session_id']}: site {session['site_id']} not in sites.csv")
            continue
        out = results_dir / session["site_id"] / f"{session['session_id']}.BirdNET.results.csv"
        wavs = [args.archive_root / "audio" / "working_wav" / row["site_id"] / f"{row['segment_id']}.wav"
                for row in sorted(segments_by_session[session["session_id"]], key=lambda r: r["segment_start_local"])]
        missing = [w for w in wavs if not w.exists()]
        week = geomodel_week(datetime.fromisoformat(session["start_datetime_local"]))
        status = "done" if out.exists() and not args.overwrite else "missing WAVs" if missing or not wavs else "to do"
        print(f"  {session['session_id']}  {len(wavs)} hour(s), week {week}  {status}"
              + (f" ({len(missing)} of {len(wavs)} missing)" if missing else ""))
        if status == "to do":
            plan.append((session, site, week, wavs, out))

    hours = sum(len(p[3]) for p in plan)
    print(f"\n{len(plan)} session(s), {hours} hour(s) to analyse.")
    if args.dry_run or not plan:
        return 0

    started = time.time()
    failed = 0
    for index, (session, site, week, wavs, out) in enumerate(plan, 1):
        if args.stop_after and datetime.now().strftime("%H:%M") >= args.stop_after:
            print(f"Stopping: it is after {args.stop_after}; {len(plan) - index + 1} session(s) left for the next run.")
            break
        out.parent.mkdir(parents=True, exist_ok=True)
        part = out.with_name(out.name + ".part")
        cmd = [str(python), str(analyze), *map(str, wavs), "-o", str(part), "--min-conf", str(args.min_conf)]
        if args.geomodel == "filter":
            cmd += ["--lat", site["latitude"], "--lon", site["longitude"], "--week", str(week)]
        if species_file:
            cmd += ["--species", species_file.name]
        if args.threads:
            cmd += ["--threads", str(args.threads)]
        t = time.time()
        print(f"[{index}/{len(plan)}] {session['session_id']} ({len(wavs)} h) ...", end=" ", flush=True)
        result = subprocess.run(cmd, cwd=args.birdnet_dir, capture_output=True, text=True)
        if result.returncode != 0 or "skipped" in result.stdout:
            failed += 1
            part.unlink(missing_ok=True)
            print("FAILED")
            print((result.stdout + result.stderr).strip()[-2000:])
            continue
        add_taxon_group(part, group_of)
        if args.geomodel == "save":
            geo = out.with_name(f"{session['session_id']}.geomodel.csv")
            g = subprocess.run([str(python), "-c", GEO_HELPER, site["latitude"], site["longitude"], str(week), str(geo)],
                               cwd=args.birdnet_dir, capture_output=True, text=True)
            if g.returncode != 0:
                failed += 1
                part.unlink(missing_ok=True)
                print("FAILED (Geomodel list)")
                print((g.stdout + g.stderr).strip()[-2000:])
                continue
        part.replace(out)
        print(f"ok ({(time.time() - t) / 60:.1f} min)")

    if species_file:
        Path(species_file.name).unlink(missing_ok=True)
    print(f"\nDone in {(time.time() - started) / 60:.1f} min, {failed} failed.")
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
