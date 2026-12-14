#!/usr/bin/env python3
"""Draw one spectrogram image per hour, next to its Opus listening copy.

The website shows the image as the timeline background of an hour, so it is a
long, thin strip: 3600 px wide (one pixel per second), 0 to 12 kHz, dark marks
on a light background (greyscale PNG). The site lays it over its chart paper with
mix-blend-mode: multiply, so white becomes the paper and the marks read as ink.
It is made from the Opus copy, so it can be run for any processed hour, before
or after BirdNET.

Images drawn before 23 Nov 2026 have no tone curve and look nearly blank on the
site; images drawn before 14 Dec 2026 leave very quiet hours (Goonengerry at
night) nearly blank. Redraw them with --force.

    python3 scripts/make_spectrograms.py --archive-root /media/tom/archive/soundscape_atlas --dry-run
    python3 scripts/make_spectrograms.py --archive-root /media/tom/archive/soundscape_atlas --only AU_NSW_BOOMERANG_FALLS
    python3 scripts/make_spectrograms.py --archive-root /srv/archive/soundscape_atlas --public --only AU_NSW_GOONENGERRY_NP --force

--public draws the published hours' images from their mastered public copies
(audio/public_opus/, what the site plays); publish_session.py draws those itself
when it makes a copy, so --public is only for redrawing.

Existing images are kept unless --force is given. About a minute and a half
of one CPU core per hour (each hour is measured, then drawn); --jobs runs
several hours at once. upload_to_r2.py uploads each image with its hour.

Requires ffmpeg on PATH, a version that puts pitches where they belong: ffmpeg
6.1 (Ubuntu 24.04) draws a 1 kHz tone at about 3 kHz and 4 kHz at about 6 kHz
when the picture stops at 12 kHz; 8.0 (the G14) is right. Every run checks this
with a test tone first and refuses to draw if it is off. The images published
before 14 Dec 2026 were drawn with 6.1.
"""

from __future__ import annotations

import argparse
import os
import subprocess
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from functools import cache
from pathlib import Path

LISTENING_DIR = Path("audio", "listening_opus")
PUBLIC_DIR = Path("audio", "public_opus")  # mastered public copies (publish_session.py)
DEFAULT_SIZE = "3600x200"
TOP_HZ = 12000

# Tone curve, applied after negate (255 = silence, darker = louder). Without it an
# hour uses only grey levels of about 170-255 and the strip looks nearly blank. The
# curve is the same for every hour: grey 250 and lighter stays white, 178 and darker
# becomes as dark as the site's ink (42), with a gentle power curve between so the
# background hiss stays pale.
TONE_LIGHT = 250
TONE_DARK = 178
TONE_POWER = 1.9
TONE_INK = 42

# Quiet hours are lifted before they are drawn. Some places are so quiet at night
# (Goonengerry, about 20 dB below Booyong) that the tone curve leaves the whole hour
# white, and the site's Contrast slider cannot bring back what was drawn white. So
# each hour is measured first: the median level of its spectrogram, the background
# most of the picture sits at. An hour whose background is below BACKGROUND_DB is
# drawn as if it were that much louder (at most MAX_LIFT_DB); hours at or above it
# are drawn without a lift. Only the picture is lifted, never the audio. Quiet
# hours still look quieter than loud ones, down to that background.
BACKGROUND_DB = -96.0
MAX_LIFT_DB = 24.0
MEASURE_WIDTH = 360   # the measuring pass: same rows, fewer columns (the cost is the same)
MEASURE_DRANGE = 120  # dB below full scale, so a very quiet hour is still measured


def ffmpeg_filter(size: str, lift_db: float = 0.0) -> str:
    tone = f"255-{255 - TONE_INK}*pow(clip(({TONE_LIGHT}-val)/{TONE_LIGHT - TONE_DARK},0,1),{TONE_POWER})"
    return (
        (f"volume={lift_db:.1f}dB," if lift_db else "")
        + "aformat=channel_layouts=mono,"
        f"showspectrumpic=s={size}:mode=combined:color=intensity:scale=log:fscale=lin:"
        f"stop={TOP_HZ}:legend=0:drange=80:limit=0,"
        f"format=gray,negate,lut=c0='{tone}'"
    )


@cache
def pitch_error(rows: int) -> str:
    """Draw a 6 kHz test tone; '' when it lands half way up the picture, else what went wrong."""
    hz = TOP_HZ // 2
    cmd = [
        "ffmpeg", "-hide_banner", "-nostdin", "-loglevel", "error",
        "-f", "lavfi", "-i", f"sine=f={hz}:sample_rate=48000:d=4",
        "-lavfi", "aformat=channel_layouts=mono,"
        f"showspectrumpic=s=64x{rows}:mode=combined:color=intensity:scale=log:fscale=lin:"
        f"stop={TOP_HZ}:legend=0:drange=80:limit=0,format=gray",
        "-f", "rawvideo", "-pix_fmt", "gray", "-",
    ]
    result = subprocess.run(cmd, capture_output=True)
    if result.returncode != 0 or len(result.stdout) != 64 * rows:
        return f"ffmpeg could not draw the test tone: {result.stderr.decode(errors='replace').strip()}"
    brightness = [sum(result.stdout[r * 64:(r + 1) * 64]) for r in range(rows)]
    row = max(range(rows), key=brightness.__getitem__)  # rows count down from TOP_HZ
    drawn = TOP_HZ * (1 - (row + 0.5) / rows)
    if abs(drawn - hz) > 2 * TOP_HZ / rows:
        return (f"this ffmpeg draws a {hz} Hz test tone at {drawn:.0f} Hz, so every image would "
                "show the wrong pitches; draw on a machine with a newer ffmpeg (the G14)")
    return ""


def background_db(opus: Path, size: str) -> float:
    """The median level of the hour's spectrogram, in dB (the same rows as the picture)."""
    rows = int(size.split("x")[1])
    cmd = [
        "ffmpeg", "-hide_banner", "-nostdin", "-loglevel", "error",
        "-threads", "2", "-i", str(opus),
        "-lavfi", "aformat=channel_layouts=mono,"
        f"showspectrumpic=s={MEASURE_WIDTH}x{rows}:mode=combined:color=intensity:scale=log:fscale=lin:"
        f"stop={TOP_HZ}:legend=0:drange={MEASURE_DRANGE}:limit=0,format=gray",
        "-f", "rawvideo", "-pix_fmt", "gray", "-",
    ]
    result = subprocess.run(cmd, capture_output=True)
    if result.returncode != 0 or not result.stdout:
        raise RuntimeError(result.stderr.decode(errors="replace").strip() or f"ffmpeg exit {result.returncode}")
    levels = sorted(result.stdout)
    return levels[len(levels) // 2] / 255 * MEASURE_DRANGE - MEASURE_DRANGE


def lift_for(background: float) -> float:
    """How much to lift an hour's picture: up to BACKGROUND_DB, in 0.5 dB steps; none below 1 dB."""
    lift = min(MAX_LIFT_DB, round((BACKGROUND_DB - background) * 2) / 2)
    return lift if lift >= 1 else 0.0


def render(opus: Path, png: Path, size: str) -> tuple[Path, float, str]:
    tmp = png.with_suffix(".png.tmp")
    started = time.time()
    problem = pitch_error(int(size.split("x")[1]))
    if problem:
        return png, 0.0, problem
    try:
        lift = lift_for(background_db(opus, size))
    except RuntimeError as error:
        return png, time.time() - started, f"measuring: {error}"
    cmd = [
        "ffmpeg", "-hide_banner", "-nostdin", "-loglevel", "error", "-y",
        "-threads", "2", "-i", str(opus),
        "-lavfi", ffmpeg_filter(size, lift),
        "-f", "image2", "-c:v", "png", str(tmp),
    ]
    result = subprocess.run(cmd, capture_output=True, text=True)
    if result.returncode != 0:
        if tmp.exists():
            tmp.unlink()
        return png, time.time() - started, result.stderr.strip() or f"ffmpeg exit {result.returncode}"
    os.replace(tmp, png)
    return png, time.time() - started, ""


def main() -> int:
    parser = argparse.ArgumentParser(description="Spectrogram strips for the website")
    parser.add_argument("--archive-root", required=True, help="archive folder that holds audio/listening_opus/")
    parser.add_argument("--public", action="store_true",
                        help="draw from the mastered public copies in audio/public_opus/ instead")
    parser.add_argument("--only", action="append", default=[], metavar="SITE_ID", help="limit to a site (repeatable)")
    parser.add_argument("--size", default=DEFAULT_SIZE, help=f"image size WxH (default {DEFAULT_SIZE})")
    parser.add_argument("--jobs", type=int, default=1, help="hours rendered at once (default 1)")
    parser.add_argument("--force", action="store_true", help="redo existing images")
    parser.add_argument("--dry-run", action="store_true", help="list what would be done")
    args = parser.parse_args()

    root = Path(args.archive_root) / (PUBLIC_DIR if args.public else LISTENING_DIR)
    if not root.is_dir():
        print(f"error: {root} does not exist", file=sys.stderr)
        return 1

    todo = []
    skipped = 0
    for opus in sorted(root.glob("*/*.opus")):
        if args.only and opus.parent.name not in args.only:
            continue
        png = opus.with_suffix(".png")
        if png.exists() and not args.force:
            skipped += 1
            continue
        todo.append((opus, png))

    print(f"{len(todo)} hour(s) to render, {skipped} already done")
    problem = pitch_error(int(args.size.split("x")[1]))
    if problem:
        print(f"error: {problem}", file=sys.stderr)
        return 1
    if args.dry_run:
        for opus, png in todo:
            print(f"  {png.relative_to(args.archive_root)}")
        return 0

    errors = 0
    started = time.time()
    with ThreadPoolExecutor(max_workers=max(1, args.jobs)) as pool:
        for i, (png, seconds, error) in enumerate(pool.map(lambda pair: render(pair[0], pair[1], args.size), todo), 1):
            if error:
                errors += 1
                print(f"[{i}/{len(todo)}] FAILED {png.name}: {error}", file=sys.stderr)
            else:
                print(f"[{i}/{len(todo)}] {png.name} ({seconds:.0f} s)")
    print(f"done in {(time.time() - started) / 60:.1f} min, {errors} error(s)")
    return 1 if errors else 0


if __name__ == "__main__":
    sys.exit(main())
