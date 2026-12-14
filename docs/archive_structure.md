# Archive structure and ingest

## Audio tiers

| Tier | Where | Format | Uploaded |
|---|---|---|---|
| Raw | original recorder files, anywhere on the archive drive | as recorded (e.g. MixPre: 48 kHz / 24-bit / 2–3 ch BWF) | never |
| Working | `<archive-root>/audio/working_wav/<SITE_ID>/<SEGMENT_ID>.wav` | 48 kHz stereo, source bit depth, one clock hour | never |
| Listening | `<archive-root>/audio/listening_opus/<SITE_ID>/<SEGMENT_ID>.opus` | Opus 128k constrained VBR, stereo (~58 MB/h) | to R2, same relative path |
| Public | `<archive-root>/audio/public_opus/<SITE_ID>/<SEGMENT_ID>.opus` (+ `.png`) | as Listening, made from Working by `publish_session.py`: low cut 100 Hz, session gain + limiter, cut ends, 10 s fades | to R2 instead of the listening copy, under the listening copy's key |

`listening_opus_path` in `segments.csv` is the path relative to `<archive-root>`,
so the R2 object key can mirror it.

The metadata lives on the drive as well, never in the public repository:

```
<archive-root>/
  metadata/             sites, sessions, segments, birdnet_detections (CSV)
  ingest_manifest.csv   one row per raw recording
  audio/                working_wav/, listening_opus/, public_opus/
  birdnet_allgroups/    BirdNET+ V3 results (every group, no location filter)
                        and a Geomodel list per session (run_birdnet.py)
  birdnet/              older runs (to 1 Dec 2026, birds and frogs, filtered
                        by location); review_birdnet.py's clip cache
```

Start `metadata/` from the repository's `metadata_template/`, and set
`SOUNDSCAPE_METADATA_DIR=<archive-root>/metadata` in `~/.profile`. Every
script reads it, and refuses to run without it. Keep `metadata/` under its own
version control (e.g. `git init` there, local or a private remote) and in the
drive's backups.

## Segments

Segments are clock-aligned. A recording from 17:15:28 to 08:03:00 becomes
`…_1715` (17:15:28–18:00), `…_1800`, …, `…_0800` (08:00–08:03).
Partial segments shorter than 60 s are dropped (`--min-segment-seconds`).

IDs follow `SITEID_YYYYMMDD_HHMM` (segment start, recorder clock). The session ID
uses the same pattern for the recording's start.

## Ingest workflow

`scripts/ingest_recordings.py` needs Python 3.9+ and ffmpeg/ffprobe with libopus.

1. **Scan** the raw folder. This reads BWF timestamps, rejoins files the recorder
   split at the 4 GB limit, and writes one manifest row per continuous recording.
   Where a Pro Tools copy has cut the BWF date short (`2023-09-2`), the date is
   taken from the Sound Devices iXML `FILE_UID`; files with neither are skipped.

   ```
   python3 scripts/ingest_recordings.py scan \
       --raw-dir <raw folder> --manifest <archive-root>/ingest_manifest.csv \
       --timezone Australia/Sydney
   ```

2. **Edit the manifest** (spreadsheet or text editor):
   - `site_id`: must exist in `sites.csv`. Leave blank to skip a row.
   - `timezone`: IANA name of the site's timezone.
   - `channels`: which source channels form the stereo pair (`1,2`), or a single
     channel to duplicate (`3`).
   - `clock_offset_minutes`: correction if the recorder clock was wrong
     (e.g. `-1440` for a recording dated one day late, or `-600` for a clock
     left on another timezone).
   - `microphones`, `notes`: free text. `notes` stays in the manifest only.

3. **Dry run, then process.**

   ```
   python3 scripts/ingest_recordings.py process \
       --manifest <archive-root>/ingest_manifest.csv \
       --archive-root <archive-root> --operator "Name" --dry-run
   ```

   Drop `--dry-run` to encode. Re-running is safe: finished segments are skipped
   and CSV rows are never duplicated. New segments are added with
   `published=false`.

4. Run `scripts/validate_metadata.py` (process does this automatically) and
   `scripts/build_web_metadata.py`.

## Species detections (BirdNET)

1. Run BirdNET+ V3 on the working WAVs with `scripts/run_birdnet.py` (dry run
   first). It needs a checkout of
   [birdnet-V3.0-dev](https://github.com/birdnet-team/birdnet-V3.0-dev) with
   its `.venv` (default `~/birdnet-v3`). The listening is the expensive part,
   so it is done once and keeps everything: every taxon group (birds, frogs,
   mammals, insects, ...) and every species, with no location filter. Results
   go to `<archive-root>/birdnet_allgroups/<SITE_ID>/<SESSION_ID>.BirdNET.results.csv`
   with BirdNET's location model (Geomodel) for the site and the week of the
   session beside them (`<SESSION_ID>.geomodel.csv`: each species' probability
   that week and its maximum over the year). Choosing happens at import.
   Finished sessions are skipped, so a stopped run can be restarted;
   `--stop-after 23:30` starts no new session after that time (the G14 is off
   from midnight). `--geomodel filter` is the old behaviour (drop species
   unlikely at the place in the run itself).

   ```
   python3 scripts/run_birdnet.py --archive-root <archive-root> --only <SITE_ID> --dry-run
   ```

   `<archive-root>/birdnet/` holds the runs up to 1 Dec 2026, which kept birds
   and frogs only and filtered by location in BirdNET. Importing the all-groups
   results gives the same detections (checked 14 Dec 2026: the same 105,210
   calls, scores differing by at most 0.0002), so no script reads it any more.

   Results from BirdNET-Analyzer (Raven tables or CSV) can be imported too.
   The working WAVs are named by segment ID, so each result maps to its
   segment and times are relative to the segment start.
2. Import (dry run first):

   ```
   python3 scripts/import_birdnet.py --model "BirdNET+ V3.0.1" --min-confidence 0.75 \
       --group-min-confidence Amphibia=0.5 --dry-run
   ```

   It reads `<archive-root>/birdnet_allgroups/` (or `--results`) and keeps a
   call when its taxon group is in `--groups` (default birds and frogs), when
   BirdNET's Geomodel finds the species plausible at the place in the
   session's week (at least `--geo-threshold`, default 0.03, as BirdNET's own
   filter; results without a Geomodel list, such as `birdnet/` or
   BirdNET-Analyzer output, pass this test), and when its score reaches its
   threshold:

   - Detections below `--min-confidence` (default 0.25) are dropped. The
     website shows every imported detection, with an option to show only
     confident ones (90% or more, or checked by ear).
     A higher threshold keeps `birdnet_detections.csv` smaller in git.
     Keeping BirdNET's own output at 0.25 means the threshold can be changed
     later with a re-import instead of a new BirdNET run.
   - `--group-min-confidence` sets another threshold for one taxon group:
     BirdNET scores frogs lower than birds, so frogs use 0.5. It needs the
     `taxon_group` column that `run_birdnet.py` adds to its results.
   - Human and noise classes (human voice, engine, dog, aircraft, ...) are
     dropped unless `--keep-non-birds` is given. Segments with possible human voices (25% or more) are listed so you
     can listen before publishing them.
   - Re-importing a segment replaces its detections. Detection IDs stay the
     same, and `review_status` values you set by hand are kept.
   - Calls checked by ear and found right (`birdnet_reviews.csv`) are kept
     whatever their score, group or place: that is how mammals, insects,
     reptiles and species unlikely at the place reach the site, once checked.
     `--confirmed-only` takes only those calls and adds them, replacing nothing
     (to add new verdicts without touching anything else):

     ```
     python3 scripts/import_birdnet.py --model "BirdNET+ V3.0.1" --confirmed-only
     ```
   - Interesting finds to check by ear (mammals and reptiles, sensitive
     species, `scripts/watch_species.csv`) in the published audio:
     `review_birdnet.py serve --finds --interesting --per-find 2`; one species
     everywhere: `--finds --species "Sooty Owl" --all-audio`; clips checked
     before, to listen again: `--recheck "Marbled Frogmouth"`.
3. Check the detections by ear with `scripts/review_birdnet.py serve` (a page
   on http://127.0.0.1:8765, this computer only; marks are saved in
   `birdnet_reviews.csv` in the metadata folder):
   - **Species sample**: about 30 random detections per species, spread over
     the score range and over the places, with the scores hidden.
     `review_birdnet.py apply` then writes `species_thresholds.csv`, with a
     `status` per species:
     - `counting`: a threshold where BirdNET is right 90% of the time
       (`--target`). Set only with 30 checks from 2 places (`--min-reviews`,
       `--min-places`) and when the checks clearly support it: all of them
       right, a logistic fit (Wood & Kahl 2024) that the checks above it agree
       with, or the usual cut-off right 90% of the time.
     - `too_few_checks`, `unclear` (too few checks at high scores) or
       `not_reliable` (right less than 90% of the time even above the usual
       cut-off): no threshold, so the species keeps the usual cut-off.

     Only `counting` species are meant to count in session summaries. Nothing
     is hidden automatically; a threshold of 1.00 written by hand hides a
     species. Give `apply` the same `--min-confidence` and
     `--group-min-confidence` as the import. Re-import with
     `--species-thresholds <metadata>/species_thresholds.csv` to use them.
   - **Hour check**: each species' best detection in each published hour
     (or `--hours`). `apply` sets `review_status` to confirmed or rejected
     for that species in that hour. `--no-hours` leaves it out.
   - `--published-only` samples only the published audio (inside each
     session's public window) and leaves out species on
     `scripts/sensitive_species.csv` or `scripts/out_of_range_species.csv`
     where each list applies (`applies_in`, `not_in`):
     use it for clips listeners may be given later, such as an answer key.
   - Listeners on the website check clips too (`scripts/listener_checks.py`,
     see docs/website.md, Listener checks); `apply` reads their decided
     clips from `listener_checks.csv`, and Tom's mark wins on the same clip.

   ```
   python3 scripts/review_birdnet.py serve --archive-root <archive-root> --top 20
   python3 scripts/review_birdnet.py apply --group-min-confidence Amphibia=0.5 --dry-run
   ```
4. Rebuild with `scripts/build_web_metadata.py`.

## Publishing a session

The usual way is one command per session, from the repository folder:

```
python3 scripts/publish_session.py <SESSION_ID> --dry-run
python3 scripts/publish_session.py <SESSION_ID> --start 15:38 --except 02:00
```

It lists every hour with its BirdNET calls, any possible human voice (from
the raw BirdNET output, 25% or more) and how its audio will be edited, asks,
and then:

1. marks the hours in `segments.csv` and the cut ends in `sessions.csv`;
2. makes each published hour's **public copy** from its lossless working WAV,
   in `audio/public_opus/` with its own spectrogram: low cut at 100 Hz
   (24 dB/octave), the session's gain (`sessions.csv` `public_gain_db`: one
   value for every hour, measured on the first run to bring the published
   part to about -26 LUFS, boosts only, at most +24 dB) with a limiter at
   -1 dBFS, the cut ends removed, 10 s fades wherever the published
   audio starts or stops (the ends, and either side of a held-back hour),
   Opus 128k. Each copy records how it was made, so unchanged hours are
   skipped on a re-run. The listening copies in `audio/listening_opus/` are
   never changed;
3. works out the acoustic indices;
4. checks the metadata, uploads to R2 (the public copies, under the usual
   keys), rebuilds `website/api` (with weather and bird plates) and serves the
   preview of exactly what will be public. It prints the two git commands that
   make it live.

Choosing what is published:

- `--except HOUR` holds an hour back (`15:00`, `15:33` or `15`; a date and
  time when a session runs over 24 hours); `--include HOUR` publishes it again.
- `--start TIME` / `--end TIME` cut the recording before / after a local time,
  for example setting up and packing away; `none` removes a cut.
- The first run publishes every hour but the `--except` ones; later runs
  remember held-back hours and cuts, so name only what changes.
- It refuses sessions that BirdNET has not been run on, and hours with
  possible voices need a yes after listening.

Other options:

- `--no-upload`: a local try-out; does steps 1 to 3 and serves the preview,
  but leaves the bucket and `website/` alone.
- `--unpublish`: takes the whole session off again (removes its files from the
  bucket after asking, and rebuilds `website/api`).

The website build applies the cut ends too: a cut hour starts or ends at the
cut, and its BirdNET calls are kept only inside the published part, timed from
its new start. The steps are described below; they can also be run by hand,
but then the audio is the plain listening copy (no low cut, cuts or fades).

## Acoustic indices

`scripts/compute_indices.py` works out standard ecoacoustic indices (ACI,
ADI, AEI, BI, NDSI, acoustic entropy H and the RMS level) for every complete
clock minute of each hour, from the lossless working WAVs, and keeps them in
`acoustic_indices.csv` in the metadata folder. They are not published yet; they
are for describing and comparing places later. About 30 s per hour on an idle
machine; finished hours are skipped. The script's header describes each index.

```
python3 scripts/compute_indices.py --archive-root <archive-root> --only <SITE_ID> --dry-run
```

## Publishing audio to R2

1. Mark the segments to publish: set `published=true` in `segments.csv`.
2. Draw their spectrograms, if not done yet (about a minute per hour; existing
   images are kept):

   ```
   python3 scripts/make_spectrograms.py --archive-root <archive-root> --only <SITE_ID> --dry-run
   ```
3. Upload them (dry run first):

   ```
   python3 scripts/upload_to_r2.py --archive-root <archive-root> \
       --remote r2:<bucket> --public-base-url https://<bucket public URL> --dry-run
   ```

   Only published segments are uploaded, each to the same path as its
   `listening_opus_path`, with its spectrogram beside it when there is one. The script then checks the bucket and sets
   `public_url` for exactly the published segments it holds. It clears
   `public_url` for the rest, but leaves hand-entered URLs that point elsewhere
   alone. Objects for segments that are no longer published are listed;
   `--prune` deletes them after asking. `R2_REMOTE` and `R2_PUBLIC_BASE_URL`
   can replace the two flags.
4. Rebuild with `scripts/build_web_metadata.py`, then add the weather for any
   new session: `python3 scripts/fetch_weather.py --data website/api/data.json`
   (writes `website/api/weather/`; only rounded coordinates are sent).
5. Fetch bird plates for any newly published species:
   `python3 scripts/fetch_bird_plates.py --data website/api/data.json --art website/art`.
   Species without a plate are listed in `website/art/birds/CREDITS.md`, and
   frogs come from `scripts/make_frog_plate.py` (see [website.md](website.md)).
6. Preview with `python3 scripts/preview_site.py --archive-root <archive-root> --published-only`,
   then commit and push `website/`.

### One-time R2 setup

- Create the bucket and give it public access, through a custom domain or the
  r2.dev URL. That public URL is `--public-base-url`.
- Create an R2 API token with **Object Read & Write** on that bucket, then
  `sudo apt install rclone` and run `bash scripts/setup_r2_remote.sh`. It asks
  for the access key, secret (hidden) and S3 endpoint, creates the rclone
  remote `r2` and checks the connection. The keys stay in rclone's config,
  never in this repository or your shell history.
- Optionally add `export R2_REMOTE=r2:<bucket>` and
  `export R2_PUBLIC_BASE_URL=<public URL>` to `~/.bashrc`, so `upload_to_r2.py`
  needs no flags.
- No CORS rule is needed: the website plays audio and shows spectrograms
  without one. The bucket's existing rule does no harm.

- After the first upload, open a segment and check that the player shows its
  length. A blank or infinite duration means range requests are not being
  served, and seeking will not work.

## Reorganising the drive

Recordings are identified by the BWF originator reference inside each file, not
by path. After moving or renaming raw files, run `scan` again: paths are updated
and everything filled in by hand is kept. Rows whose files disappeared are marked
`not found in last scan`.

## Rules of thumb

- Two recorders at one site at the same time need **separate site IDs**
  (e.g. `…_DAM_A`, `…_DAM_B`). Otherwise their segment IDs collide, and the
  ingest refuses the second recording.
- Keep the manifest on the archive drive, not in this public repository. Raw
  folder names can contain private locations.
