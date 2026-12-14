# The website

A static site in `website/`, served by Cloudflare Pages: plain ES modules, no
build step, a "field notebook" look (paper, ink, Fraunces and Inter) and our own
map drawn by MapLibre. The site serves its own fonts and uses the R2 bucket
for map tiles. The production site also loads GoatCounter for analytics. The
atlas reads `website/api/data.json` and one detections file per hour, built by
`scripts/build_web_metadata.py`; audio, spectrograms and the map file come from
the R2 bucket.

## Screens

- **Atlas** (`#/`): the map, with named areas at low zoom and labelled places
  when zoomed in, and the places as an accordion (country › state › area ›
  place). While everything published is in one country, state and area, that
  chain is a single heading instead ("Northern Rivers", "New South Wales,
  Australia · 3 places · 82 h"; pressing it shows them all on the map), and
  the accordion returns as soon as a level has two entries. Otherwise every
  level with only one entry is open at first, so the places show straight
  away. Opening a section flies the map there; closing it zooms back out a
  level. Each place row shows its habitat, sessions and hours, and a ▶ that
  plays its best moment without opening anything. The map leaves room on the
  right for the place names, which sit to the right of the dots; a name that
  would cover another place's dot moves above or below it, or to the left
  (an invisible icon layer over the dots, `places-keepout`). Clicking a place
  shows its card with a play button and "Open place": on wide screens in the
  sidebar, in place of the list (with its most heard birds and frog as small
  plates, each opening the place on that species; "← All places", or "←" and
  the species when one is searched for, or Escape, brings the list back); on
  phones at the bottom of the map. The play button plays the place's hour without leaving the map, the
  same for every visit: an hour marked `featured` in segments.csv (from its
  start); otherwise the session of the liveliest dawn hour (most detections),
  from half an hour before its dawn chorus is at its fullest (the same moment
  the session notes show; half an hour before sunrise if there's no real
  chorus); otherwise the liveliest hour from its busiest five minutes
  (`quickListen()` and `chorusPeak()` in `js/data.js`).

  Above the places, **Find a bird or frog** (`#/?species=<scientific-name>`):
  suggestions as you type (plate, name, scientific name, places and
  sessions), matching the start of the name or of any word in it, or the
  scientific name. Picking one replaces the accordion with a card (plate,
  "heard at 8 places, in 11 sessions · mostly 06:00–09:00" and a 24-hour
  strip) and the places it was heard at, by area, each with its sessions: a
  strip of the session with night shaded and a mark wherever the species
  called, a link that opens the place at the hour of its clearest call, and
  ▶ to hear that call from the map. On the map the other places dim and each
  place is ringed by the share of its hours with the species. Arriving with
  `?species=` frames the places it was heard at, whatever the map showed
  before, and a place card open before stays open only if the species was
  heard there; `?focus=<place>` keeps the earlier view when the place is in
  sight, and otherwise centres on it. A place is
  listed only after **3 calls** there, or one checked by ear (`MIN_CALLS` in
  `js/data.js`), so a stray BirdNET detection does not put a bird on the map.
  A species on a **sensitive-species list** is left out of the published data
  at every place published more precisely than the list allows (most places,
  which are exact): no plate, lane, count or calls there, so place pages and
  data.json do not name it either. Where it remains (places published coarsely
  enough), the search names only the area, and only when the area has more
  than one published place (otherwise the state); see "Sensitive species".
- **Place** (`#/site/<site_id>?at=<segment_id>`): under the name, a Play
  button for the place's best moment (the same one its atlas card plays, from
  `quickListen` in `js/data.js`), so the first screen on a phone can be
  listened to; then description and inset map (wide screens: the map, the
  counts and "Find a species heard here" in the right-hand column, so the
  first session is on the first screen), then one chart per recording
  session. Each chart spans the session from its
  first to its last second, with the start and end labelled, night shaded,
  sunset and sunrise marked, unpublished hours hatched, and an activity curve
  of detections per five minutes. Click anywhere to listen from that moment.
  The hour you are in opens right below the chart (the two work as one): the
  spectrogram strip and one lane per species, with the species list, zoom, a
  confident-only filter and the recording notes under "More". On wide screens
  its controls are one row (the arrows, the title with its help, Comment at
  time, Save hour, Play); phones put Play across under the title.
  A **Contrast** slider (beside Zoom above the spectrogram on wide screens, in
  More on phones; "Normal" resets it) darkens the pale greys the calls sit in
  while the faintest hiss stays white: CSS `brightness()` then `contrast()`
  on the image, through `--spec-b` and `--spec-c` on the page (so every
  spectrogram follows), before the night theme's `invert(1)`. It is kept in
  this browser (`specContrast` in localStorage). Drag the
  highlighted window or use the arrows to move through the session; during
  playback the window follows. `&t=<seconds>` after `?at=` also cues the
  player at that second of the hour, paused (browsers only start sound on a
  press): the direct links in social posts use it. Back (or Forward) to a
  place page whose `?at=` is an hour of the session playing stays with the
  playing hour: the player has run on since that address was written. The
  router marks each history entry it draws (`history.state.seen`) to tell a
  revisit (`ctx.revisit`) from a link, and a link still goes to its hour.
  An hour with no detections says "BirdNET named no species in this hour"
  when other hours of its session have some (BirdNET runs over whole
  sessions), else that species have not been identified yet.
  After the hour, **session notes** (`js/notes.js`): first bird of the
  morning, dawn and evening chorus at their fullest, voices in the night, the
  quietest stretch, most heard birds and the frogs, each moment playable;
  written from sure detections only (checked by ear or at least 70%), loaded
  when the session scrolls into view.
  Below the sessions, "Heard here": an even grid of plates, each with a ring
  for its share of the calls, birds first, then frogs. Enlarge opens the
  illustration in a dialog: with a mouse, a magnifier on the plate that shows
  on hover or focus; on a touch screen, a button under it.

  A species can be followed through the sessions (`&species=`): picked with
  "Find a species heard here" in the header, by pressing its plate, or
  carried over from the atlas search. A card above the sessions says how
  often it was heard here; each chart gets a lane marking every five minutes
  it called, with its clearest call flagged in red, and a line underneath
  ("153 calls in 7 hours, between about 16:00 and 09:30" and a button for the
  clearest call); sessions without it fade back; and the hour in detail opens
  with its lane focused. Pressing a plate jumps to the open session if it
  contains the species, or to the newest session that does. It keeps the open
  hour when the species was heard there and otherwise shows the hour of its
  clearest call. The × on the card clears the selection.

  Help text sits behind small (i) buttons by the headings (Sessions, the hour
  view, Session notes, Heard here; `info()` in `js/util.js`), never
  in tooltips, so it works by touch too. Floating labels show the chart time,
  call details and comment previews.
- **Species** (`#/species`, `js/speciesindex.js`): every bird and frog heard
  so far, most calls first, with a field that narrows the list as you type:
  on phones a list, on wide screens a grid of plates with All · Birds · Frogs
  beside the field. Each opens on the atlas with the places it was heard at (`#/?species=`), as
  if picked in the atlas search; species on a sensitive list count sessions.
- **About** (`#/about`).
- **Library** (`#/library`): create an account or sign in with a username and
  password. The library opens saved sessions and hours at their recording and
  lets the listener remove favourites. On phones, under it, **Appearance**
  (Auto, Light, Dark) and a link to About, which the tab bar has no room for;
  wide screens have both in the top bar, so they are left out there.

**Top bar** (wide screens): Atlas, Species, About, Library, then Appearance
(an icon showing Auto, Light or Dark, opening the three choices) and **Sign
in**, which goes to Library and comes back to the recording it was pressed
on. Signed in, Sign in becomes the listener's name, opening Administration
(admins) and Sign out (`mountAccountMenu()` in `js/library.js`).

**Phones** (up to 860 px wide, designed for the 375 px iPhone SE; `isPhone()`
in `js/util.js` matches the CSS). The pages built differently on phones (the
atlas, place pages, Species) are drawn again in place when the width crosses
it, keeping the scroll; a half-written session comment survives (drafts per
session in `js/comments.js`, for the visit):

- A **tab bar** at the bottom (Atlas, Species, Library) replaces the top bar;
  the player bar sits on top of it, and appears only once something has played.
- **Atlas**: one thing at a time, the **map** or the **list**, with a button
  at the bottom to switch (`showChrome` and `setMode` in `js/atlas.js`; the
  choice lasts while the page is open, and `?focus=` from a place's "← Atlas"
  always opens the map). The map is full screen, with the site's name on it
  (opens About); tapping a place opens its card at the bottom, which hides the
  List button (the card has ×), and flying to a place keeps it above the card.
  The list is a page of its own over the map: "Places", the search field, and
  the places under their areas' names (no levels to open), each with the plate
  of its most-heard species, opening its page, and ▶ for its best moment.
  Picking a species replaces the places with where it was heard (as on wide
  screens); on the map it shows as a chip above the button, whose name opens
  the list and × shows every place again. (Until 27 Nov 2026 the list was a
  sheet over the map, dragged between three heights.)
  Boxes over the map are rounded and the list covers it whole: Chrome treats an
  opaque, square box over the map's WebGL canvas as covering it and skips the
  canvas under a vertically mirrored copy of the box (a blank strip on the map).
- **Place page**, built differently (`js/site.js`): the place line ("‹ Dunoon ·
  Northern Rivers", the way back to the atlas), the name, one line of facts
  (habitat, height, species) and the Play button, which hides while the place
  plays (the bar and the hour have Pause). Then three tabs (`createTabs`), one
  shown at a time: **Listen** (the sessions, each titled in few words, "22–23
  Aug 2024 · 19 h 12 min · winter", with its hour, moments and comments, and
  "How to read this page" at the end in place of ⓘ buttons), **Heard here**
  (every plate) and **About** (the description, care for the place, sessions
  and hours, the inset map, resized when the tab opens). The page opens on
  Listen, or on the tab last open at this place while the page stays open; an
  hour or a species in the address opens Listen, and so does following a
  species from its plate. No species search: the plates do that. (Until 27 Nov
  2026 it was one long page, about six screens while playing.)
- **Session notes** (`js/notes.js`): only the playable moments, as a row of
  buttons to swipe through, titled "Moments".
- **Hour view**: no weather line and no sun times (the chart marks them);
  swipe the header, or the spectrogram when not zoomed, sideways for the next
  or previous hour. While its hour plays it shows the bird of the moment with
  Comment and Save as icons beside it, and Pause between −15 and +30 s by the
  sleep timer; otherwise Play, with the two icons beside it. Each species lane
  carries its own name across the top (no name column), on a paper backing the
  playhead passes behind.
- **Plates**: three to a row, every one at once, no "% of calls" line (the ring
  shows the share) and no Enlarge buttons. A press opens the plate large with
  its scientific name and calls here, and "Follow it in the sessions" and
  "Where else it was heard". The credits line is on About.
- The map's credits start folded and the scale bar is hidden. Text fields are
  16 px, or iOS zooms into them.

Touch screens (`pointer: coarse`): controls get a 44 × 44 pt target, Apple's
minimum, often as an invisible `::after` around a smaller-looking link or
button. Hover styles apply only to devices that hover (`@media (hover: hover)`),
so a tap leaves nothing looking hovered. Taps flash ochre; charts and the
timeline allow no text selection or long-press menu.

**Care for this place**: if a place has a local conservation group in
sites.csv (`support_name`, `support_url`, `support_note`), its place page
shows it under the description (on phones, at the end of the page, and each
session's notes end with it too), and the atlas card (desktop) links to it. The link goes to the group's own donation page in
a new tab; the site never handles money and adds no tracking (`js/support.js`).

The player bar at the bottom keeps playing while you move around, and moves on
to the next published hour of the session by itself. Before anything has
played, its Play (or Space) is never dead on wide screens: it offers the hour
open on a place page, else that place's best moment, else the place picked on
the atlas, else a featured place picked at random for the visit
(`player.suggest()`, `placeSuggestion()`, `hourSuggestion()`; phones hide the
idle bar as before). Old `#/hour/<segment_id>`
links, and `?segment=<id>` links from the previous site, open the place at
that hour.

Save session and Save hour add favourites to the signed-in listener's library.
Saved recordings are visible to the listener and site administrators. Session
comments shows the 50 latest public comments, with the date and time they
were posted. Signed-in listeners can post and delete their own comments.
**Comment at time** starts a comment at the hour's playhead. Adjust the time
with the slider or remove it to leave a whole-session comment. Hover or focus
a marker on the session chart to preview its comment. Clicking or tapping
the marker opens the comment, where its timestamp plays from that moment.
Session comments use `schema/d1_library.sql` and `schema/d1_comment_times.sql`.

## Administration

Apply `schema/d1_admin.sql` after `schema/d1_library.sql`. To grant access,
run this in the D1 console with the exact username of an existing account.

```sql
INSERT OR IGNORE INTO administrators (user_name)
SELECT name FROM users WHERE name = 'your-existing-username';
```

Sign in with that account and open **Administration** from the library.
Select an account to see when it joined, its saved hours and sessions, and
its public comments. Access follows the `administrators` table and can be
revoked by deleting the account's row there.

### The bot check (Cloudflare Turnstile)

Creating an account, signing in and posting a comment pass a Cloudflare
Turnstile check (`functions/_lib/turnstile.js`, `js/botcheck.js`). The widget
is invisible unless Cloudflare wants a click, and its script loads from
challenges.cloudflare.com only when one of those forms is on screen. A token
is good for one try; the forms fetch a new one after each. If the setting
(`/api/auth/check`) or Cloudflare's script couldn't be loaded, the next
submit tries again instead of sending a form the server would refuse.

New usernames (`functions/_lib/names.js`) are folded to plain letters (NFKC,
so "Ｔｏｍ" is "Tom"), may not contain invisible, direction-changing or odd
space characters, need a letter or number, and may not mix alphabets ("Tоm"
with a Cyrillic о); "taken" ignores capitals in any alphabet. Existing
accounts sign in as before. Names are shown in `<bdi>`.

It is off until both settings exist on the Pages project, so a half-done setup
never locks anyone out:

1. Cloudflare dashboard → **Turnstile** → **Add widget**: name it Soundscape
   Atlas, hostnames `soundscapeatlas.com` and `soundscape-atlas.pages.dev`,
   widget mode **Managed**. It gives a site key and a secret key.
2. The site key is public and lives in `wrangler.toml` under `[vars]`
   (`TURNSTILE_SITE_KEY`; the dashboard cannot hold plain variables while
   `wrangler.toml` is the project's configuration). The secret key is a Pages
   secret: `wrangler pages secret put TURNSTILE_SECRET_KEY --project-name
   soundscape-atlas`, then paste it.
3. Settings only reach new deployments: push, or retry the latest deployment.
   `GET /api/auth/check` then answers with the site key instead of null.

The widget (Cloudflare dashboard → Turnstile → Soundscape Atlas, made 26 Nov
2026) covers soundscapeatlas.com and soundscape-atlas.pages.dev with their
subdomains, in Managed mode. Preview deployments have no secret, so the check
is off there.

To test locally, run `wrangler pages dev` with Cloudflare's test keys:
`--binding TURNSTILE_SITE_KEY=1x00000000000000000000AA --binding
TURNSTILE_SECRET_KEY=1x0000000000000000000000000000000AA` (always passes;
secret `2x0000000000000000000000000000000AA` always fails).

### Listener checks

Signed-in listeners check short clips: is this really BirdNET's species? Their
answers, weighed against Tom's answer key, become checks that
`scripts/review_birdnet.py apply` uses to set each species' cut-off.

- **The page**: `#/check` (`js/check.js`, under the Species tab; linked from
  the Species page, the "Heard here" help and About). It explains checking and
  asks for an account; signed in, Start checking (any species, the clips most
  in need first) or a species from the list, with the possible species apart.
  A round is 10 clips: the plate, "Is this a …?", the place and time, a bar
  with the call in the shaded part, Play, then Yes / No / Not sure (keys 1, 2,
  3; space plays). No asks what it was instead (optional). After an
  answer-key clip the listener sees Tom's answer. Each clip is a few seconds of
  the hour's public Opus file: finding the spot takes the browser about 3 s
  cold, so a quiet second audio element finds the next clip while this one
  plays (then about 0.5 s). Small files cut per clip would make every clip
  instant and allow a spectrogram per clip.

- **Clips**: `website/api/checks.json`, written by `scripts/listener_checks.py
  queue` where the archive is (the G14). Published audio only (inside each
  session's public window), about 32 clips per species spread over the scores
  and places, plus the "possible species" BirdNET never reached the usual
  cut-off for; sensitive and out-of-range species and BirdNET's scores are left
  out. Times are seconds into the segment's public audio. Rebuild it after
  publishing a session. Its private twin `<metadata>/check_items.csv` keeps the
  scores.
- **Votes**: D1 tables `check_votes` and `check_key` (`schema/d1_checks.sql`;
  the functions also create them on first use).
- **Endpoints**: `GET /api/checks/next?species=&n=` (the next clips: not yet
  answered, fewest votes first), `POST /api/checks/vote` (`{ item_id, verdict:
  right|wrong|unsure, what? }`), `GET /api/checks/me`, and for administrators
  `GET /api/admin/checks` (every vote).
- **Rules**: one answer per listener per clip; it can be changed, except on an
  answer-key clip, where the first answer stands and Tom's answer is shown
  afterwards. Answer-key clips are mixed in unannounced: half the clips until a
  listener has answered 5 of them, then 1 in 10. At most 1,000 votes per
  listener per day.
- **Answer key**: Tom's right/wrong marks from `review_birdnet.py serve
  --published-only`. Load them with `python3 scripts/listener_checks.py key >
  key.sql`, then `wrangler d1 execute soundscape-comments --remote --file
  key.sql`.
- **Bringing the votes home**: open `/api/admin/checks` while signed in as an
  administrator and save it; `python3 scripts/listener_checks.py import --votes
  <file>` writes `<metadata>/listener_checks.csv`; then `review_birdnet.py
  apply`. A listener's votes count once they have answered 5 answer-key clips
  and agreed with Tom on at least 80% of them, weighted by that agreement; a
  clip is decided when 3 such votes lean at least two to one.
- **Before the page goes public**: a rate-limiting rule on `POST
  /api/checks/vote` in the Cloudflare dashboard.

### Session summary

Under each session's notes (`js/summary.js`). It counts only species with
their own cut-off from the checks: `review_birdnet.py apply` marks them
`counting` in `<metadata>/species_thresholds.csv`, and `build_web_metadata.py`
copies that into `data.json` (`"counting": true` on the species). For the
tally, a species with a call checked by ear counts too.

- **When it shows**: once counting species cover 80% of the session's calling
  time (`COVERAGE`): species × five-minute spans, from each hour's bins, so a
  frog calling all night counts for its time, not its thousands of calls.
  Until then it is one closed line, "waiting for checks · N of M species
  ready to count" ("checked" clashed with the ✓, which means only some calls
  were checked by ear), which opens to a plain explanation and the three species whose
  checks would help most (each with a Check link). Links into the check page
  carry `from` (the recording, Species or About), so the check page offers the
  way back at the top and when a round ends.
- **What it shows**: the coverage; species (birds, frogs), sunrise and how long
  before it the first checked bird sang, the busiest five minutes; checked bird
  species per five minutes through the session, with checked frogs below; the
  dawn chorus (each checked bird's first call from 90 minutes before sunrise
  to 45 after, ▶ plays it; birds that also called in the six hours before are
  named apart); calling most of the time (share of five-minute spans); and the
  species not counted yet, with Help check.
- The dawn chorus loads the detection files of the hours around sunrise when
  the summary comes into view.

## Analytics

`js/analytics.js` sends production visits to the existing `tomarmstrong`
GoatCounter dashboard. Page paths use `/soundscapeatlas.com/` as a prefix,
and the atlas, place pages and About each have their own path. Visits track
navigation between those pages.

Filter for `soundscapeatlas.com/listen/` in the dashboard to see a recording
session's playback starts and listening duration bands. A start is counted
when audio begins, including resuming from pause. Listening time measures
active playback, and continuing into another hour in the same recording counts
as part of the same run. The duration band is sent when the run ends, including
on pause or when leaving the site. These events use public recording session IDs.

## Files

```
website/index.html      page shell: top bar, main, player
website/styles.css      all styles
website/js/app.js       routing (#/, #/site/..., #/about)
website/js/data.js      data.json -> places, sessions, hours, species
website/js/atlas.js     map and place accordion
website/js/map.js       the base map: style from the colour tokens, fonts, sources
website/js/config.js    where the map file lives (local preview or R2)
website/js/site.js      place page
website/js/sessionchart.js   one session's chart and its hour window
website/js/detail.js    the hour in detail
website/js/species.js   plate grid with rings (plates are buttons when a species can be followed)
website/js/search.js    the species search field, the card for the species picked, the 24-hour strip
website/js/player.js    the audio element, the player bar, the sleep timer, the lock screen
website/js/nowplaying.js   Now Playing, the full view behind the player bar on phones
website/js/speciesindex.js the Species page
website/js/theme.js     light, dark or the phone's setting
website/js/install.js   the Home Screen card and steps
website/manifest.webmanifest   for the Home Screen app: name, colours, icons
website/art/            bird plates, frog plates, manifest.json
website/fonts/          Inter and Fraunces (woff2, Latin), fonts.css, licences
website/vendor/         MapLibre GL JS 6.17.0, pmtiles 4.5.0, @protomaps/basemaps 5.7.2, licences
```

While audio plays, the player bar shows the recording's own clock (the time of
day at the place), a thin sound-level line and, quietly, the bird calling now
(checked by ear or at least 70% sure, with its plate); the lanes of the species
calling take on a little ochre, and the place's dot on the atlas and inset map
breathes. The level line uses Web Audio, which needs the audio fetched with
CORS: the player does that only for audio from this site or
`media.soundscapeatlas.com` (whose bucket sends the headers). Audio from any
other host plays on a fresh element without the level line, because through
Web Audio it would play silent.

The level line, and so Web Audio, is used only where it shows: wide screens
with a mouse. Phones play the plain audio element, because on iPhones Web
Audio counts as "ambient" sound: the silent switch mutes it and it stops when
the screen locks (WebKit bug 252746). Where Web Audio is used, the player asks
Safari for `navigator.audioSession.type = "playback"`.

The lock screen and Control Center (Media Session API) show the place as the
title, the day, hour and period under it, and a plate as artwork: the hour's
most-heard species with one, else the place's. Their buttons play, pause,
scrub and skip to the previous or next hour. iOS shows either ±10 s buttons or
previous/next, never both; the player registers only previous/next.

**On phones** the player bar carries a strip of the whole session across its
top: the place page's chart in small (night shading, the hour playing framed in
ochre, the red playhead). Tap or drag along it to listen from that moment; it
stands in for the hour's progress line and the previous/next buttons. Below it
are the place, the clock and Play, and nothing that the hour on the place page
and Now Playing already show (no plate, no sleep timer). The bird calling now,
else the last one heard in the hour (`player.bird`), replaces the date line
once one has called, in ochre while it calls.

**Now Playing** (phones, `js/nowplaying.js`): tapping the bar's title or
clock opens a full-screen view: the plate of the same bird (else the hour's own, as on the lock screen) (ochre ring while it
calls), the place and hour, the session's chart to tap or scrub (the same chart
as on the place page), ±15/30 s, previous/next hour, the sleep timer and "Open
place". It closes with the chevron, a swipe down, Escape or any page change. It
adds no history entry for Back: hours moving on rewrite the address in place,
and Back would land on a stale one and re-render the page. Tooltips opened
inside it are placed in the dialog (`showTip` in `js/util.js`), or the dialog
would cover them.

On the place page, the hour in detail on phones also works as a player while
its hour plays: the bird of the moment ("Calling now", "Last heard" or "Most
heard this hour"), −15 s and +30 s around Pause, and the sleep timer. On wide
screens the bar's title opens the place page at the hour playing; pressed on
that place's page, it scrolls the playing session into view instead (the
player's `reveal` event).

A press on any Play (a place's Dawn chorus, a card, a list's ▶, a moment, a
tap on a chart or a call, the bar) brings the sound up over a second instead
of all at once (`FADE_IN_MS` in `js/player.js`), starting when the audio
actually sounds (its "playing" or "seeked" event), not when the button is
pressed, so a slow start doesn't use the fade up silently. An hour that runs on
into the next doesn't fade. iPhones and iPads leave the volume with the
listener, so there it starts at full volume, as before.

The **sleep timer** (15, 30 or 60 minutes, or the end of the hour) is the moon
in the player bar on wide screens, showing the minutes left beside it while it
runs. Phones have it in the hour in detail (`createSleepControl` in
`js/player.js`) and in Now Playing, not in the bar.
The timer fades the sound over its last 8 seconds where the browser lets a page
set the volume (iOS does not) and then pauses; pausing by hand cancels it.

**Home Screen app**: `manifest.webmanifest` (name "Soundscape Atlas", Home
Screen label "Soundscape", standalone, paper colours, three icons) and
`apple-mobile-web-app-title`. Since iOS 26 any site added to the Home Screen
opens as its own app. There is no service worker, so the app needs the network
like the website.

Inviting visitors (`js/install.js`): no browser on iPhone lets a page add itself
(Safari has neither `beforeinstallprompt` nor `navigator.install`), so phones get
a small card once, after a minute of listening or 20 seconds into a later visit
(never in the Home Screen app; "×" keeps it away for 30 days), and Library has
"On your Home Screen" always on phones and tablets (not on desktop browsers,
where there is no Home Screen). Its button opens, by browser:
Android Chrome/Edge/Samsung, the browser's own install prompt
(`beforeinstallprompt`, which Chrome fires without a service worker); iPhone and
iPad, the steps through Share › Add to Home Screen (worded for either tab
layout, since the Share button moves); in-app browsers (Instagram, Facebook,
TikTok...), which cannot add to the Home Screen, the steps to open the page in
Safari first, with a Copy link button. Visits are counted in localStorage
(`visits`), and nothing is sent anywhere.

## The map

One PMTiles file of OpenStreetMap data (Protomaps' basemap), built by
`scripts/build_map_tiles.py` from Protomaps' daily world build: the world up to
zoom 6, wide areas around our places at zoom 7–10 and close-ups (about 30 km
around each group of places) at 11–14. Run it again after adding places far
from the others. It needs the `pmtiles` tool and writes
`.maptiles/soundscape-map.pmtiles` (git-ignored), which goes to the R2 bucket
as `map/soundscape-map.pmtiles`; `js/config.js` holds the public address.

`js/map.js` reads the file as three sources, coarse to fine, so a finer level
with no tiles shows the coarser one instead of a blank map. Colours come from
the tokens in `styles.css`, labels use the site's own fonts (MapLibre's
`font-faces`; no glyph server), and layers that need icon images are left out.
The places are a map layer, so their labels make room for each other.
The place picked is marked in ochre, never ink: a deep ochre dot in a soft
ochre disc, and its name stays ink with a light ochre highlight behind it (a
paler one on hover). The area pills turn cream with an ochre edge on hover.

The relief is a second file from the same script, `soundscape-terrain.pmtiles`:
Mapterhorn's terrain (zoom 0–12, terrarium WebP) for the same areas, shaded
with MapLibre's "igor" hill shade between each level's land colours and its
roads. The map must credit OpenStreetMap, Protomaps and Mapterhorn (bottom
right); the About page also names the elevation sources.

## Data the site needs from the build

Beyond each hour's basics, `build_web_metadata.py` writes:

- each session's `start_local` and `end_local`, so the chart spans the whole
  recording and unpublished hours show as gaps;
- each hour's `activity`, detections per five minutes, for the curve;
- each place's `area` (the optional `area` column in sites.csv; until it is
  filled in, `js/data.js` derives areas for the current regions) and a
  `species` summary with scientific names, for the plate grid;
- (format 3) a top-level `species` list, every species heard in a published
  hour once, as `{name, scientific, group}` plus `area_only_in` for a species
  on a sensitive list; and in each hour a `species` list of
  `[species index, calls, clearest call (second), its confidence, 5-minute bins
  with calls, checked by ear 0/1]`, most calls first. `js/data.js` adds these
  up per session and place for the search and the chart lanes, so the search
  needs nothing beyond data.json, and like every other count it only knows
  published hours.

**Sensitive species.** `scripts/sensitive_species.csv` lists the taxa whose
locations governments and BirdLife Australia blur in their own atlases, and
where each list applies (`AU-NSW`, `AU-QLD`, or `AU` for everywhere in
Australia). `scripts/fetch_sensitive_species.py` writes it from the Atlas of
Living Australia's copies of the NSW Sensitive Species List (dr487), the
Queensland Confidential Species (dr493) and BirdLife Australia's sensitive
list (dr494); run it again now and then, and when places in a new state or
country are added. Rows from other lists are kept as they are: Tom's list for
Morocco (`MA`) and, for Germany (`DE`, 10 km), the 86 birds on ornitho.de's
"Automatisch geschützte Arten" (the DDA's list of species whose records the
portal hides from the public, www.ornitho.de/index.php?m_id=156, read 14 Dec
2026) except Common Buzzard and Golden Eagle (hidden there only from courtship
or nest-site codes, which a recording cannot show), plus Hazel Grouse (Tom);
and Ground Parrot for Queensland (`AU-QLD`, 10 km; Tom, Dec 2026: the Eastern
Ground Parrot is on the NSW list but not the Queensland one).
Its regional rules are applied in all of Germany, since the page does not say
which regions they cover. `review_birdnet.py` and `listener_checks.py` apply
each list only where it applies, as the build does. The build matches species by
scientific or common name. Each list entry has a generalisation (10 km, 1 km
or WITHHOLD): a listed species' detections are published at a place only if
the place is published at least that coarsely (exact = 0, rounded = about
1 km, coarse = about 10 km; WITHHOLD never), and the build prints a note for
every species and place it leaves out (the notes are not published). Its calls
stay in the audio, unnamed. As of 25 Nov 2026 that leaves out Sooty Owl (NSW,
10 km) at Boomerang Falls, Minyon Valley and Goonengerry, and, from BirdLife's
list, Eastern Shriketit and Diamond Firetail at Imbota Dam.

**Species from elsewhere.** BirdNET sometimes names a species that does not
live in the country at all (its location filter lets some frogs through).
`scripts/out_of_range_species.csv` lists them with the countries where they do
not occur (`not_in`, e.g. `AU DE`) and why; the build leaves their detections
out there like detections rejected by ear, and prints a note for each place.
`review_birdnet.py` and `listener_checks.py` leave them out only there too (until
14 Dec 2026 they left every listed species out everywhere, so Blackbird and
Raven never reached checks in Germany or Morocco). Add a species when one turns
up. First entry (26 Nov 2026): Bokermann's Tarauaca Tree Frog, an Amazonian
frog, one call at Rocky Creek Dam. Eurasian Curlew is listed for Australia: at
Cooloola BirdNET used it for both Whimbrels and Far Eastern Curlews, so no
rename to one of them is safe; each is confirmed by ear where BirdNET used its
own name.

`scripts/fetch_weather.py` then adds `api/weather/<session_id>.json` per
session: hourly temperature, rain, cloud and wind from Open-Meteo's archive
(ERA5 reanalysis; coordinates rounded to 0.1° before sending, answers cached
in `.cache/weather/`). `js/weather.js` turns it into the "Weather" line of the
session notes and the weather under each hour's title, and works out the
moon's phase itself. `preview_site.py` runs it after each build.

## Species images

- **Mammals** (and later insects or reptiles): only species checked by ear
  reach the site (`import_birdnet.py` imports birds and frogs; calls of other
  groups only once confirmed by ear). Each kind has its own row under "Heard here", section on the Species
  page and label on the lanes (`kindOf` in `js/data.js`). Plates are cut for
  this site from 1800s public-domain plates in the same way as the birds'
  (Gould's *The Mammals of Australia*; Keulemans for the Red Fox), into
  `website/art/mammals/`, recorded in `scripts/mammal_plates.json`;
  `scripts/fetch_bird_plates.py` lists them in `manifest.json` ("mammals")
  and writes `website/art/mammals/CREDITS.md`.
- **Birds**: hand-cut 1800s plates from [Fugleramme](https://github.com/arnegiacomo/fugleramme)
  (CC BY-SA 4.0), fetched for the species in data.json by
  `scripts/fetch_bird_plates.py`, which pins a Fugleramme commit, writes
  `website/art/birds/CREDITS.md` and `website/art/manifest.json`, and lists
  the birds still without a plate. Those show a quiet placeholder.
- **Frogs**: no old plates exist for most, so `scripts/make_frog_plate.py`
  renders them in the same style from openly licensed photos. Each frog's
  source, licence, crop and hand-drawn outline is in `scripts/frog_plates.json`;
  the output is CC BY-SA 4.0 with the photographers credited in
  `website/art/frogs/CREDITS.md`. It needs OpenCV (see the script's header).
  After adding a frog, re-run `fetch_bird_plates.py` so the manifest lists it.

Files are named by the scientific name BirdNET+ V3 reports, e.g.
`crinia-signifera.webp`.

## Colours and brand

Every colour is a token in `styles.css` `:root`; nothing else in the site
names a colour. Each accent has one job:

- **ink**: text and data (detection marks, the activity curve);
- **ochre**: places and selection (map markers, the hour window, selected
  rows, which also get a thin ochre bar); `ochre-deep` for lines that must be
  seen (focus ring, hour-window edge);
- **green**: checked by ear, and links;
- **red**: now (the playhead, with a small cap, and the progress line), and errors;
- **slate**: night (and later the map's water); **dusk**: twilight. The chart's
  sky is one gradient from day to dusk at sunset to night an hour later.

**Night paper**, the dark theme, gives every token a dark value with the same
role (all text pairs at least 4.5:1); it follows the phone's setting, or the
listener's choice under Appearance (`js/theme.js`, kept in localStorage and
applied by a line in `index.html` before anything is drawn, as
`data-theme` on `<html>`). A few tokens exist for it: **plate** (plates keep a
paper disc in both themes, being ink on paper), **shadow** (shadows stay dark),
and the spectrogram is inverted and screened instead of multiplied. The map
takes its colours from the tokens when drawn, so a change of theme draws the
maps again and nothing else (`retheme()`: a place page remakes its inset map,
the atlas draws itself again from `ctx.state`; CSS repaints the rest); its
hillshade keeps dark shadows at night (`isDark` in
`js/map.js`). Declaring both schemes also keeps Safari 27.3's "Adaptive Dark
Mode" from darkening the site on its own.

The mark is three contour lines around an ochre dot: a hill on a map, and
sound spreading from the recorder. It sits inline in the top bar of
`index.html` (colours from the tokens). `website/assets/` holds `mark.svg`,
`favicon.svg` (a simpler two-ring version on a paper tile), `favicon-32.png`,
`apple-touch-icon.png`, the app icons `icon-192.png`, `icon-512.png` and
`icon-maskable-512.png` (the mark on paper, its lines a little heavier, rendered
from `mark.svg` with headless Chrome; the maskable one smaller, inside the safe
zone) and `social.png`, the 1200 × 630 link-preview image,
drawn by `scripts/make_social_image.py`. That script can add one hour's
spectrogram strip (`--segment`), but only for a published hour.

Some browsers make a Home Screen icon without reading the page's icon links, or
from the biggest icon among them. A friend adding the site from Ecosia got a plain
"S" (14 Dec 2026). So `index.html` also lists `icon-512.png` and `icon-192.png`
as `rel="icon"`, ahead of the small ones so tabs keep the SVG. And the site root
holds `favicon.ico` (16–48 px from `favicon.svg`, 64–256 px from `icon-512.png`,
all PNG inside) plus `apple-touch-icon.png` and `apple-touch-icon-precomposed.png`,
copies of the one in `assets/`. Without them those addresses fall through to
`index.html`, with a 200. Change the icon in `assets/` and copy it to the root again.

Spectrogram PNGs get a fixed tone curve in `make_spectrograms.py` and are laid
over the chart paper with `mix-blend-mode: multiply`. Each hour is measured
first: an hour whose background is quieter than `BACKGROUND_DB` (most of
Goonengerry's night) is drawn as if it were up to 24 dB louder, so its calls
don't vanish into white. Only the picture is lifted, not the audio.
`--public` redraws the images of published hours from their mastered copies. The images keep
their names on R2 and are cached for a day, so after a redraw bump
`SPECTROGRAM_VERSION` in `js/data.js` (it goes on every image link). Draw them
on the G14: the laptop's ffmpeg 6.1 puts pitches in the wrong place, and the
script refuses to run there.

## Preview

```
python3 scripts/preview_site.py --archive-root /media/tom/archive/soundscape_atlas
```

Builds test data from the metadata folder into `.preview/` (ignored by git)
and serves `website/` on http://127.0.0.1:8790/ with that data and the
archive's audio laid over it. By default every processed hour is shown;
`--published-only` shows exactly what will be public. `website/api` is never
written, so unpublished hours cannot reach the public repository.

## Social posts

```
python3 scripts/make_social_post.py AU_NSW_BOOMERANG_FALLS_20240823_0600 --start 06:06:21 --number 1 --stills
python3 scripts/make_social_post.py AU_NSW_BOOMERANG_FALLS_20240823_0600 --start 06:06:21 --number 1
```

Makes the weekly post (the "Weekly session post" mockup, approved 24 Nov 2026)
from one published hour: a 1080 × 1920 MP4 of 45 s (`--length`), its caption
for Instagram and for Bluesky/Mastodon with the direct `&t=` link, and a cover
picture, all in `social/` (ignored by git). Without `--start` it takes the
liveliest stretch of the hour. `--stills` writes three frames instead, in a few
seconds; the video takes about three minutes.

The frames are `scripts/social/post.html`, drawn in headless Chrome one by one
and encoded by ffmpeg; the maps are drawn once by the site's own map code
(`scripts/social/map.html`, needs `.maptiles/`). The spectrogram is drawn
sharp from the clip's audio (24 px a second by default, `--zoom`), each
frequency measured against its own background so calls stand out. The species
panel follows the website's "now calling": BirdNET at least 70% sure, or
checked by ear; a species stays at least 3.5 s. The sound is the public copy,
brought to about −16 LUFS with at most 6 dB of limiting on the loudest peaks.

Everything comes from `website/api` and the public audio, so a post shows
nothing the site does not. With the archive drive connected it also checks
BirdNET's voice scores for the clip and stops if there are any
(`--voices-checked` once you have listened).

## Still to do

- Fill in the `area` column in sites.csv (the Saarland places have no area yet).
- Plates for the birds that have none, in Fugleramme's style (status 24 Nov 2026):
  - All of NSW (20 sessions, 12 places): 113 bird species; 63 have a picture
    (Fugleramme at a7848e0, plus our own cuts), covering 93.5% of the
    detections. Of the 50 without, the 16 most heard bring it to 99.3%:
    Australian Logrunner, Albert's Lyrebird, Fuscous Honeyeater, Pale-yellow
    Robin, Pacific Emerald Dove, Russet-tailed Thrush, White-eared Honeyeater,
    White-headed Pigeon, Rose-crowned Fruit Dove, Green Catbird, Striated
    Thornbill, Buff-rumped Thornbill, Shining Bronze Cuckoo, Mistletoebird,
    Wompoo Fruit Dove, Scarlet Robin. Done: White-throated Treecreeper,
    Australian Logrunner (Prêtre's plate in Temminck: Gould's has a painted
    landscape behind the birds, which does not cut cleanly), Albert's Lyrebird
    (Gould's Supplement, 1869), Fuscous Honeyeater, Pale-yellow Robin,
    Pacific Emerald Dove, White-headed Pigeon, Wompoo Fruit Dove,
    Rose-crowned Fruit Dove, White-eared Honeyeater, Scarlet Robin,
    Striated Thornbill, Buff-rumped Thornbill, Russet-tailed Thrush (Keulemans,
    in Seebohm & Sharpe's Monograph of the Turdidae); on 25 Nov 2026 Green
    Catbird, Shining Bronze Cuckoo, Mistletoebird, Paradise Riflebird and
    Large-billed Scrubwren, so every bird at Boomerang Falls has a plate. The
    rest have under 20 calls each; listen to them before cutting (some will be
    BirdNET mistakes).
  - Fugleramme's issue #406 (a contributor adding ~70 Australian birds) is
    landing in batches; re-pin `fetch_bird_plates.py` when new ones arrive.
  - Our own cuts: Fugleramme's `tools/platereview` (sparse checkout in
    `~/Documents/projects/fugleramme-tools/`, outside this repository) cuts the
    bird from a public-domain scan; each plate is recorded in
    `scripts/bird_plates.json` (scan, artist, the cutting spec) and
    `fetch_bird_plates.py` credits it under "Cut for this site". Keep the
    whole vignette; check the cut on a loud ground and at ring size.
  - Sources: Gould's *The Birds of Australia* on the Internet Archive; the
    State Library of New South Wales copy (`birdsaustralia4goula` and its
    sibling volumes) has cleaner paper than the BHL copy, whose plates show
    the facing text through. Wikimedia's image server rate-limits scripts hard.
- Size plates by the bird, not the whole drawing: tall vignettes (a vine with
  long tendrils, as for the Fuscous Honeyeater and Brown Gerygone) leave the
  birds tiny in the rings. Fugleramme keeps a bird box per plate for this;
  the site could crop or scale to it.
- Redraw the frogs, and a frog entry for each new frog.
- Spectrograms for the hours not drawn yet (`scripts/make_spectrograms.py`).
- Species search: German names (and German sensitive species) once the German
  places are published; a family word per species, so "owl" also finds the
  Boobook; perhaps a page per species later.
- A slot for a site photo once there are photos.
