# Demo video pipeline

Turns a plain-English product flow into a polished MP4. A CDP-driven Chrome
walks the flow while frames and input are captured, ffmpeg assembles the frames
into a variable-rate video, zoom regions are derived from the click telemetry,
and a compositor renders the finished video — eased zoom and pan, a synthesized
cursor, and a styled window frame.

## Layout

```
./                  repo root — every path in this README is relative to it
  pipeline/
    driver.mjs      launches Chrome, runs a flow, captures frames + input telemetry
    target.mjs      loads a target: app URL + credentials
    script.mjs      compiles a plain-text script into a scenario module
    assemble.mjs    frames -> raw.mp4 (+ raw.mp4.cursor.json), applies cuts / fast-forwards
    frames.mjs      which frames a cut keeps (it resumes on the newest frame inside
                    it), and FRAME_PATCHES: invented values painted over real ones
                    on the raw frames (see "Frame patches")
    project.mjs     click and zoom-step telemetry -> <take>.recordly (one zoom region per click cluster)
    compose.mjs     <take>.recordly + video -> final.mp4 (zoom, cursor, window frame)
    narrate.mjs     say-cues -> speech, muxed onto the video (optional)
    tighten.mjs     removes dead air: frozen + silent stretches, and the tail
    cards.mjs       branded intro/outro cards, joined onto the video, and section
                    cards cut in before a beat (optional)
    inserts.mjs     still images shown in the app window after a section card
                    (a manifest part's "inserts"; see "Stills inside a part")
    diagram.mjs     diagram spec -> full-frame PNGs, one per build-up step
                    (see "Diagrams")
    explainer.mjs   explainer spec -> an MP4 of diagrams that build
                    themselves in time (see "Explainer videos")
    explainer-author.mjs  an explainer's storyboard -> its generated script,
                    shots and provenance sidecar; --check (see "Explainer videos")
    sketch.mjs      hand-drawn strokes and isometric blocks for the sketch3d look
    voice-design.mjs  a more expressive voice from a description (ElevenLabs
                    voice design or remix): three previews to pick from, then
                    a voice id (see "Expressive voices")
    voiceover.mjs   an explainer's script.md -> narration track + the time of
                    every section, marker and word (see "Explainer videos")
    music.mjs       background music mixed under the joined video
                    (a manifest's "music"; see "Background music")
    vendor/         third-party code kept with its licence: music-engine
                    (MIT, the music engine) and lucide (ISC, the icons)
    timemap.mjs     time across the stages, both ways (the .timemap.json maps); node timemap.mjs <video> <time>
    author.mjs      observed trace -> .demo + selector sidecar; sizes narration
                    to measured waits (see "Generating the whole script from
                    plain English")
    brand.mjs       StyleGuide.txt -> colours and fonts, shared by every stage
    tts.mjs         shared text-to-speech provider + clip cache
    qa.mjs          quality gate: overlap, sync, dead air, frozen/loading, lineage
    build.mjs       one command per video: record + render + gate each part, join
    paths.mjs       where stages read/write (DEMO_OUT, default out/)
    publish.mjs     publishes a finished video after final approval: Drive and
                    YouTube upload, video state, Jira comment (see "Publish a finished video")
    memory.mjs      project memory: feature catalogs, source diffs, sync lock,
                    the shared memory store (see "Project memory")
    lessons.mjs     the self-learning loop: evidence, lesson outcomes, what a
                    lesson needs next, and memory/pipeline-lessons.md to and from the store
    extract.mjs     Claude reads a finished session for facts, a handoff and
                    proposed lessons (Claude Code login or the API; see "Shared memory store")
    runlog.mjs      the run journal: each build step's inputs, files and outcome,
                    the build lock, and what --resume may skip (see "Resuming a build")
    store.mjs       the shared memory store: one Weaviate collection of typed
                    records, or a file standing in for it (see "Shared memory store")
    memory-index.mjs  what the store knows about the repo: every file and sidecar
                    (kind, video, app, private, hash, generated from) and each
                    video's state
    test/           unit/ and integration/ suites, node:test (see "Tests")
  targets/
    signed-in.json          template for an app that needs sign-in
    local-app.json          the Express app in sample-app/
    <name>.local.json       credentials — gitignored
  input/                    START HERE: the text description of each video
    _template.flow          copy to <name>.flow and write your steps
    <name>.flow             plain English, one step per line — the human input
                            (an explainer's flow has scenes instead of steps)
    example-review.flow     the example explainer's flow
  explainers/               explainer videos (see "Explainer videos")
    <name>/storyboard.json  authored from the approved flow, with sources
    <name>/script.md        generated: the narration, in sections with markers
    <name>/explainer.json   generated: the shots
    <name>/explainer.provenance.json  generated: what came from what, with hashes
  scenarios/                what the walk OBSERVED, and hand-written scenarios
    <name>.trace.json       the observed walk of input/<name>.flow: selectors +
                            measured wait times
    grammar-tour.trace.json example trace: every step op author.mjs reads,
                            annotated (authors to grammar-tour-trace.demo)
    <name>.mjs              hand-written scenarios, when a flow needs real
                            control flow — see "b. A scenario" below
  videos/                   one manifest per finished video: its parts, settings,
                            and how they join (see "Build a whole video")
    grammar-tour.json       example manifest, annotated: records the example
                            trace against the sample app
  scripts/                  what gets EXECUTED: the DSL, generated or hand-written
    <name>.demo             generated from scenarios/<name>.trace.json
    <name>.selectors.json   its sidecar — must sit beside the .demo (see below)
    grammar-tour-trace.demo generated from scenarios/grammar-tour.trace.json
    grammar-tour.demo       plain-text flow, every command documented
    signed-in-tour.demo     a flow that signs in on camera
  brand/
    StyleGuide.txt          brand colours and fonts, read by brand.mjs
                            (compose.mjs paints the frame with them too)
    *logo-white.png         the logo on the title cards (the first match)
    *.ttf / *.otf           optional: brand font files, registered at render time
  avatar/           presenter avatar clips made by hand in ElevenCreative, gitignored
                    (see "Avatar cards")
  docs/             C4 architecture model and its renderings
  .github/workflows/ docs.yml (docs check), tests.yml (unit + integration tests),
                    osv-scanner-pr.yml (dependency scan)
  sample-app/       a small Express app to record against (npm install && npm start)
  sample/           model videos new ones should match: cards, outro, pacing
  memory/           what the project has learned: rules.md (imported by CLAUDE.md),
                    pipeline-lessons.md, and features/<app>/<feature>.md linking each
                    feature to its videos
  config/           generic settings: sources.json (online feature sources),
                    destinations.json (where finished videos are published)
  .env.example      template for .env — copy and fill in
  .env              optional, gitignored: KEY=VALUE for env: references in targets
  out/              generated: frames/, frames.json, actions.json, *.mp4, <take>.recordly
  profile/          generated: the Chrome user-data-dir the takes run under
```

Everything inside `out/` (the folder itself stays, via `out/.gitkeep`), plus
`profile/`, `.env` and `targets/*.local.json`, is gitignored. Note what
that means for `scenarios/*.trace.json`: it is the one artifact here that cannot
be rebuilt from anything else, which is why it lives in `scenarios/` and not in
`out/`.

**Architecture diagrams** are in [`docs/`](docs/C4.md) — C4 at three
levels, with a component diagram for every stage including `author.mjs`, and
one for the test suites.
`docs/C4.md` reads anywhere; the same model is also published as C4-PlantUML
(`docs/c4-*.puml`) and a StarUML project (`docs/ProductVideo-C4.mdj`). All three
are generated from `docs/c4-model.mjs` — change the model there and re-run
`node docs/c4-model.mjs`; do not edit an output.

**Persistence diagram.** Where the pipeline keeps what it knows, in PlantUML,
generated by `docs/persistence-model.mjs` from the record types in
`pipeline/store.mjs`: `docs/persistence-layers.puml` shows the three memory
layers as a graph (in a session's context, searched by meaning, looked up
exactly) and the edges between records (lineage, a video's builds and reviews,
a session's facts and lessons, evidence counting toward lessons).

Three pieces, separable on purpose:

| Piece | Answers | Lives in |
|-------|---------|----------|
| **target** | *which* deployment, and how to sign in | `targets/<name>.json` |
| **flow** | *what* to do on screen | `input/<name>.flow` (plain English) or `scripts/<name>.demo` |
| **pipeline** | how it becomes a video | `pipeline/*.mjs` |

**`input/` and `scenarios/` are what you author; `scripts/` is what runs.** A
plain-English `.flow` in `input/` and the `.trace.json` observed from walking it
in `scenarios/` are inputs — hand-written,
diffable, the things worth arguing about in review. The `.demo` is generated from
the trace and can be thrown away and rebuilt; `node pipeline/author.mjs --check`
fails while a committed one differs from what its trace generates. Keeping them apart stops the
question "is this file the source or the output?" from ever coming up.

The one exception is `<name>.selectors.json`, which stays in `scripts` beside
its `.demo`: `script.mjs` finds it by swapping the extension on the script path,
so moving it breaks compilation. It is generated alongside the `.demo` from the
same trace, so it belongs on the generated side anyway.

Keeping the target separate means the same flow records against localhost,
staging or a customer sandbox by swapping `--target`, and means credentials
never appear in a flow file.

## Prerequisites

| What | Status here | Notes |
|------|-------------|-------|
| Node 22.12+ | ✅ v24.1.0 | required by puppeteer-core 25 |
| Chrome | ✅ `C:\Program Files\Google\Chrome\Application\chrome.exe` | auto-detected; override with `CHROME_PATH` |
| ffmpeg + ffprobe | ✅ 9.0 (Gyan build, via winget) | installed to `%LOCALAPPDATA%\Microsoft\WinGet\Packages\`. Override with `FFMPEG` / `FFPROBE` |
| `pipeline/node_modules` | run `npm install` in `pipeline/` | pulls `puppeteer-core` and `@napi-rs/canvas` |

ffmpeg was installed by winget, which edits PATH — a shell opened **before** the
install will not see it until restarted.

The app you are recording must already be running. The pipeline never starts
your dev server; if it is down, start it yourself first.

## Usage

### Build a whole video with one command

A video is described by a manifest in `videos/<name>.json`: its parts (one take
each, in order), the settings every stage runs with, and how the parts are
joined. `build.mjs` records and renders every part into its own folder,
gates each on `qa.mjs`, joins them and gates the result:

```powershell
cd pipeline
node build.mjs ..\videos\grammar-tour.json                       # the annotated example
node build.mjs ..\videos\<name>.json --only member               # rebuild one part
node build.mjs ..\videos\<name>.json --only member --no-record   # re-render it, no Chrome
node build.mjs ..\videos\<name>.json --join-only                 # just re-join and re-check
node build.mjs ..\videos\<name>.json --resume                    # continue an interrupted or failed build
node build.mjs ..\videos\<name>.json --out <dir>                 # out of tree: writes only under <dir>, records nothing
```

**Out of tree (`--out <dir>`).** Everything the build writes goes under `<dir>`:
the build folder `<dir>/<name>/`, the output `<dir>/<output file name>` and the
music bed beside it. It records nothing in `memory/` (no video state) and
mirrors nothing to the shared store, so the build counts for nothing: what a
test, or a trial build, needs. Inputs (scripts, explainers) are read as usual,
and the TTS cache stays shared unless `TTS_CACHE_DIR` moves it.

**Resuming a build.** Every build keeps a journal, `out/<name>/run.json`
(`runlog.mjs`), and holds `out/<name>/run.lock` while it runs.
- **One build at a time.** A second build of the same video is refused while
  the first runs. A lock whose process is gone (a closed laptop, a killed
  terminal) means that build was cut off: the next build says which step it
  stopped in. Ctrl+C marks the step interrupted on the way out.
- **`--resume` skips what is done.** A step is skipped when it finished in an
  earlier run, its inputs are the same (its arguments, the manifest's `env`, the
  files it was given, and the previous step's outputs and inputs) and the files
  it wrote are as it left them. The first step that differs runs, and every step
  after it: each step's inputs include the step before it's inputs as well as its
  outputs, so a change reaches a later step even past a step that wrote the same
  files (compose reads assemble's `raw.mp4`, not only project's zoom regions). A
  file edited by hand counts as a change.
- **What it can't see.** A step's files are the ones that changed in its folder
  while it ran, so no stage has to declare them. Settings read from `.env` are
  not part of a step's inputs: after changing one, build without `--resume`.
- **A recording is not resumed halfway.** An unfinished `record` step records
  the take again from the start.
- **The music step and the join go together.** `music.mjs` mixes into the
  joined file in place, so when music must run again the join runs again too.
- **Shared visibility.** After each step the journal is mirrored to the shared
  memory store (`memory.mjs run sync`) as `run` and `step` records, so anyone
  can see what is running, finished or was cut off. Resuming itself is local to
  the machine that holds the files.

**Checked before anything records.** A build stops, or warns, before the first
take when it can already tell the take would be wasted:
- **Scripts out of step with their traces** stop it (below).
- **A recording profile that is not signed in** stops it. Every part that will
  record runs `driver.mjs <script> --preflight` first: it opens the part's start
  page in its own profile, with its target, and checks that the page opens
  (a signed-out profile bouncing through single sign-on fails with
  `net::ERR_ABORTED`), that it stays on the app's own site (a sign-in page
  elsewhere means signed out; a regional host of the same domain is fine), and
  that the first screen the take waits for appears (or the sign-in screen, when
  the target signs in itself). It closes Chrome and records nothing. On failure
  it prints the command that opens that profile so you can sign in by hand.
  `--no-record` skips it, and so does `--resume` for a take that finished.
- **The account's state, where a take depends on it** is a warning. A part can
  list look-only checks in `"preflight"` (below): a page of the app to open and
  something that must not show there (`"absent"`, for example an AI agent
  switched on for the inbox that replies, or an after-hours auto-reply) or must
  show (`"present"`, for example an empty thread). The preflight opens each page
  in the part's profile, looks for up to `"withinS"` (default 8) seconds,
  clicks and types nothing, and prints the part's `"warn"` text for each check
  that fails. A list with a mistake in it stops the build before anything runs.
  The pages and selectors are the app's, so they belong in the (private)
  manifest. Three takes of a live-agent video were ruined on the reply side by
  account state nobody could see from the script.
- **A later part that closes a popup after its first line** is a warning: the
  join starts every part after the first just before its first spoken line, so
  a popup it closes after that line has started stays in the joined video. Move
  the guard before the line.
- **Low free memory before compose** waits up to a minute for memory to free
  up (under 3 GB free; compose renders every frame in memory and has been killed
  partway), then warns and goes on. If it is killed, free memory and rerun with
  `--resume`.

```jsonc
{
  "name": "<name>",
  "output": "out/<name>.mp4",
  "env": { "ZOOM_DEPTH": "2", "AUTO_SPEED": "10" },   // every stage of every part
  "crossfadeS": 0.75,
  "leadS": 0.6, "tailS": 1.6,     // silence kept either side of a join
  "parts": [
    { "name": "admin",  "script": "scripts/...-admin.demo",  "before": "printed before the take" },
    { "name": "member", "script": "scripts/...-member.demo", "before": "...",
      "preflight": [                // look-only account checks before the take (warnings)
        { "open": "/settings/inboxes/{inboxId}", "absent": "<selector of an agent switched on>", "warn": "the inbox still has an AI agent on" }
      ] },
    { "name": "how", "explainer": "explainers/x",           // an explainer: nothing recorded
      "intro": "Headline | Subhead", "outro": "Thanks | ... | help@example.com" }
  ]
}
```

- **Explainer parts** (see "Explainer videos") need a storyboard. They run
  `explainer-author.mjs --check` on it, `voiceover.mjs`, then
  `explainer.mjs` with the layout gate and review stills, then `cards.mjs` with
  the part's `intro`/`outro`, and `qa.mjs --cues none`; they join like any
  other part, so one video can mix takes and explainers.
- **Per-part folders.** Each part builds in `out/<name>/<part>/` (the stages
  honour `DEMO_OUT`), so one take never overwrites another's `raw.mp4`,
  `final.mp4`... The TTS cache stays shared in `out/tts`.
- **Joins are measured, not hand-picked.** A part keeps `tailS` of silence after
  its last word and the next keeps `leadS` before its first; they crossfade for
  `crossfadeS`.
- **It stops on the first failed gate** and says which part to fix and how to
  rerun. `--no-gate` keeps going (failures are still reported).
- The visual review still belongs to the **video-qa** agent: the build prints the
  stills folders to hand it.
- A record of what was built — trims, per-part verdicts — is written to
  `out/<name>/build.json`. Each part's `startS`..`endS` is what was kept of
  it, on the part's own clock; `atS` is where it starts in the joined video,
  and `crossfadeS` the join's dissolve. `publish.mjs` places chapters and
  subtitles with them (a record without `atS` is placed from its trims).
- **Every build is recorded as the video's state.** That covers a build that
  finished, one that failed the quality gate, and one that failed outright.
  `build.mjs` writes `memory/features/<app>/<name>.state.json`, next to the page
  that names the manifest:
  - the status;
  - the last build: outcome, scope, output, length;
  - qa counts per part and for the joined video;
  - a history.

  It regenerates the page's "Video status" section from that file, and mirrors
  the state to the shared memory store (`video sync`): the video, its last build,
  review and publication, and evidence of what went wrong. Record the visual review with
  `node memory.mjs video review <name> PASS|FAIL --findings <file>`. The status
  then reads one of: not built, build failed, qa failed, awaiting review,
  review failed, done, accepted or published. `node memory.mjs video state <name>` prints it.
  When the user takes a build that did not pass both gates, record it with
  `node memory.mjs video accept <name> --reason "<their words>" --findings <file>`:
  the status reads accepted, with the reason and the open findings, and
  `publish.mjs` allows it. It is never recorded as a PASS, and a later build
  needs both gates or a new acceptance.

### Run the stages yourself

Every stage is a script in `pipeline`, run from that directory. Each one also
has an npm alias, which is the quickest way to see what stages exist:

```powershell
cd pipeline
npm run                    # lists them all
```

| Step | Stage | npm alias | Reads | Writes |
|------|-------|-----------|-------|--------|
| 2 | `script.mjs` | `npm run compile` | `scripts/*.demo` | `scenarios/*.mjs` |
| 3 | `driver.mjs` | `npm run record` | a flow + a target | `out/frames/`, `actions.json`, `frames.json` |
| 4 | `assemble.mjs` | `npm run assemble` | `frames.json`, `actions.json` | `out/raw.mp4` (or `cut.mp4`) + telemetry |
| 6 | `project.mjs` | `npm run project` | `<take>.cursor.json` | `out/<take>.recordly` |
| 7 | `compose.mjs` | `npm run compose` | the take + the project | `out/final.mp4` |
| 8 | `narrate.mjs` | `npm run narrate` | `final.mp4` + cues | `out/final-narrated.mp4` |
| 9 | `tighten.mjs` | `npm run tighten` | `final-narrated.mp4` | `out/final-narrated-tight.mp4` |
| 10 | `cards.mjs` | `npm run cards` | the newest stage + `brand` | `out/*-carded.mp4` |
| 10b | `inserts.mjs` | — (run by `build.mjs`) | the carded video + `cards/sections.json` + images | `out/final-narrated-tight-carded-inserted.mp4` |
| — | `diagram.mjs` | — (rendered by `inserts.mjs`, or by hand) | `diagrams/*.diagram.json` + `brand` | PNGs, one per step |
| — | `explainer-author.mjs` | — (by hand; `--check` in pre-commit, CI and `build.mjs`) | `explainers/<name>/storyboard.json` + its flow | `script.md`, `explainer.json`, `explainer.provenance.json` |
| — | `voiceover.mjs` | — (run by `build.mjs` for an explainer part, or by hand) | `explainers/<name>/script.md` | `narration.m4a`, `timing.json`, `narration.json` |
| — | `explainer.mjs` | — (run by `build.mjs` for an explainer part, or by hand) | `explainers/<name>/explainer.json` + `timing.json` (+ `narration.m4a`) | an MP4 (+ `layout.json`, `stills/`), or a PNG still |
| 10c | `music.mjs` | — (run by `build.mjs` after the join) | the joined video + a `music` block | the same MP4, with music |
| 11 | `qa.mjs` | `npm run qa` | the deliverable, the narrated take, the cues | `out/qa/qa.json` + stills; exit 1 on a failure |
| — | `author.mjs` | `npm run author` | `scenarios/*.trace.json` | `scripts/*.demo` + `*.selectors.json` |
| — | `build.mjs` | `npm run build` | `videos/<name>.json` | every stage of every part, then the joined video |

Every stage reads and writes the folder in `DEMO_OUT` (default `out/`); that is
how `build.mjs` gives each part its own. The driver talks to Chrome on
`CDP_PORT` (default 9333) while a take runs — localhost only, but any local
process can reach a signed-in session through it for that time.

> **Passing a flag through npm on Windows: quote the separator.** In PowerShell,
> `npm run tighten -- --dry-run` **silently runs the real thing** — PowerShell
> consumes the bare `--` as its own end-of-parameters token, so npm never
> forwards it and the stage never sees `--dry-run`. There is no error; you just
> get a render you did not ask for. Write `npm run tighten '--' --dry-run`, or
> skip the alias and call the stage directly:
>
> ```powershell
> node tighten.mjs --dry-run          # always works, every shell
> ```
>
> The steps below use the `node` form for that reason. The npm aliases are for
> the no-argument case and for discovery.

### 1. Point at an app (optional: with credentials)

A **target** says where to record and how to sign in. It is optional — a
scenario can carry its own `APP` — but it is how you record the same flow
against another deployment, and the only place credentials belong.

Copy `targets/signed-in.json` to `targets/<name>.json` and edit it:

```json
{
  "app": "https://app.example.com",
  "startUrl": "/",
  "viewport": { "width": 1440, "height": 810 },
  "pageUrlMatch": ["auth.example.com"],

  "auth": {
    "mode": "form",
    "start": "signed-out",
    "username": "env:DEMO_USERNAME",
    "password": "env:DEMO_PASSWORD",
    "selectors": {
      "signInLink": "btn:Sign in",
      "username": "input[name=\"email\"]",
      "password": "input[type=\"password\"]",
      "submit": "btn:Log in",
      "signedIn": "::-p-text(Dashboard)",
      "userMenu": "btn:Jane Doe|JD",
      "logoutItem": "btn:Log out",
      "loginHeading": "::-p-text(Welcome back)"
    }
  },

  "secrets": { "workspaceId": "env:DEMO_WORKSPACE_ID" }
}
```

Everything except `app` is optional. Selector strings use the same grammar as a
scenario (`btn:Exact Text` or a puppeteer selector). Keys starting with `//` are
treated as comments.

More options shape the browser a take records in:

| Option | Does |
|--------|------|
| `"profile": "profile-member"` | record from this Chrome profile instead of `profile/` — one signed-in user per profile, so a video can show two users without anyone signing in on camera |
| `"blockUrls": ["*intercom.io*"]` | keep these from loading during the take (CDP `Network.setBlockedURLs`): chat bubbles and surveys that pop up over the controls a flow clicks |
| `"mockResponses": [{ "url": "*prompt/enhance*", "method": "POST", "bodyFile": "scenarios/x.enhance.json", "delayMs": 6000 }]` | answer a request the app makes with a saved response (CDP `Fetch`), after `delayMs` as the real server would, with CORS headers for the page's origin; the same URL with another method, and every other request, goes to the network. For a beat whose server side is down on the day (an AI endpoint answering 502): the app's own UI draws an answer saved from a working run. `body` (string or JSON) or `bodyFile` (from the repo root; keep a private app's file private); `status` defaults to 200. Nothing reaches the server |
| `"hideSelectors": ["[aria-label^=\"AlertBanner\"]"]` | hide these with CSS on every page of the take: app banners that have nothing to do with the flow |
| `"blurSelectors": [".photo"]` | blur these with CSS on every page of the take. A last resort for something no replacement can reach (a name inside an image): the rule is invented values, never a blur (rules.md) |
| `"styles": ["[aria-label=\"Avatar_Image\"][style*=\"/users/\"] { background-image: none !important; }"]` | extra CSS rules, injected on every page of the take with the hide and blur rules, for a change neither can make: an account photo drawn as the invented person's initials (`::after { content: "AM" }`) |
| `"replaceText": [{ "from": "Real Name", "to": "Maya Brooks" }]` | show invented text wherever the app draws the real one, in every text node, input value (a contact's Phone field; passwords never) and `data-name` attribute (avatar initials drawn by CSS), as the app redraws. Use it for phone numbers too: an invented number, never a blur (rules.md). Longer `from` first; `"whole": true` replaces only text that is exactly `from` (initials, short words). `{ "pattern": "meet\\.google\\.com/\\S+", "to": "meet.google.com/rqx-hvbn-tpw" }` swaps every match of a regular expression, for a value only known during the take (a link the app creates); patterns run before the `from` pairs. Only the browser's copy of the page changes, nothing is sent to the app, and selectors that match on text see the replaced text |

`auth.start` decides what the take opens on:

| `start` | Before rolling camera | Use when |
|---------|----------------------|----------|
| `signed-out` (default) | signs out off camera if needed | the demo shows signing in — add a `login` step |
| `signed-in` | signs in off camera if needed | the demo starts inside the app |

Nothing before the take is recorded, so the off-camera sign-in or sign-out never
appears in the video.

**Credentials never go in the committed file.** Any string may be written as
`env:VAR_NAME` and is read from the environment. Put the values in whichever of
these suits you — all three are gitignored or ephemeral:

```powershell
# a) targets/<name>.local.json — deep-merged over targets/<name>.json
#    { "auth": { "password": "hunter2" } }

# b) .env — KEY=VALUE, read automatically
#    DEMO_PASSWORD=hunter2

# c) the shell, for a one-off
$env:DEMO_USERNAME='demo@acme.com'; $env:DEMO_PASSWORD='hunter2'
```

`DEMO_APP`, `DEMO_USERNAME` and `DEMO_PASSWORD` also work with **no target file
at all** — enough to point an existing flow somewhere else for one run:

```powershell
$env:DEMO_APP='https://staging.example.com'; node driver.mjs ..\scenarios\tour.mjs
```

Precedence, later wins: scenario exports → `targets/<name>.json` →
`targets/<name>.local.json` → `/.env` → `DEMO_*` variables.

The driver prints the resolved target when it starts. Usernames are printed (they
appear on camera during an on-camera sign-in anyway); passwords never are.

### 2. Describe the flow

Two ways, same result — a script compiles into a scenario, so you can start with
a script and drop to a scenario when you need real control flow.

#### a. A script (`scripts/<name>.demo`)

Plain text, one command per line. `scripts/grammar-tour.demo` documents every
command; `scripts/feature.demo` is a real flow.

```
target: acme-staging

selectors:
  dashboard = text "Dashboard"
  settings  = button "Settings"

beat Sign in
  login
  wait @dashboard within 30s
  hold 2s

beat Settings
  click @settings
  hover text "Members"
  hold 1.5s

beat Done
  logout
  hold 2s
```

Header directives, all optional, all before the first beat: `name`,
`description`, `target`, `app`, `start` (start path), `viewport` (`1440x810`),
`match` (comma-separated extra hosts), and `selectors:` opening a block of
`name = <selector>` definitions.

Selectors — `button "Text"` (exact text / aria-label / inner `img[alt]`; use
`button "A" or "B"` for alternatives), `text "Text"`, `css <raw selector>`,
`ask "description"` (below), or `@name` for one defined above. A bare `"Text"`
defaults to a button for `click` and to text everywhere else.

#### Generating the whole script from plain English

You do not have to write a `.demo` at all. Describe the flow in ordinary
language and let the **author-demo** skill walk the real app through the Claude
in Chrome extension, recording what it finds:

```
input/<name>.flow          plain English, one step per line — you write this
        │
        ▼   Claude drives your browser, timing every wait
scenarios/<name>.trace.json    selectors + MEASURED wait times
        │
        ▼   node author.mjs ../scenarios/<name>.trace.json
scripts/<name>.demo  +  scripts/<name>.selectors.json     generated
```

The trace is the interesting artifact: it records, per step, the element, the
selector it answers to, and **how long the wait actually took**. `author.mjs`
turns that into the DSL — sizing the narration to each measured wait, deriving
the holds from real speech lengths, reporting any line that would not fit, and
emitting a ready-to-paste `SPEEDS_MS` range for whatever narration cannot cover.

That last part is the reason this is code and not a prompt. A hand-written
script guesses how long the app takes, and guessing low is not a small error —
narration stops, the screen keeps moving, and the video is silent for the
difference. Both scripts here were written with `hold 7s` against generation
that measured 36.6s in one run and 43s in the next, and both shipped
double-digit silences that had to be found and fixed afterwards.

Supply *more* narration lines than you think will fit; the generator places what
the measurement allows and tells you what it dropped.

**A page `open` before the line has ended is noted.** A `say` does not block,
so the flow runs on while the voice speaks. `author.mjs` keeps the flow's own
clock and prints `note: beat "<title>": open <url> starts ~Ns before "<line>"
ends` when the hold before an `open` is shorter than the line at
`CHARS_PER_SEC`: the end of the line would play over a loading page, and a
section card there must wait for the line. Lengthen the hold it names.

**Define each selector once.** A trace's top-level `selectors` table gives each
element a name with its `intent`, `spec` and `evidence`. Steps then say only
`"name": "heading"`, and a step's own intent/spec/evidence override the table.
`scenarios/grammar-tour.trace.json` shows the shape. A step that names a
selector missing from the table is an error, not a guess.

**Generated scripts are checked against their traces.** A trace's script lives at
`scripts/<trace name>.demo`, and `node pipeline/author.mjs --check` re-authors
every `scenarios/*.trace.json` in memory and fails if a committed script or
sidecar is missing or different. It also fails if a `.demo` says it was
generated but no trace has its name. Line endings are ignored. The check runs in
the pre-commit hook and on every PR (`.github/workflows/docs.yml`), so change the
trace and regenerate, never the `.demo`. `build.mjs` runs the same check on the
scripts its parts record before anything is recorded or rendered, so a trace
edited after its script was generated (a new intro or outro: cards read the
script) stops the build with what to regenerate.

**Scripts are refused before a take when they would fail during it:**
- **A section that talks before its page has loaded.** After a `card`, a page
  reached by `open` or a `click` needs a `wait` (or `wait ... gone`) before the
  section's first `say`, or the line plays over a loading page. Compiling the
  script (`script.mjs`, the driver) fails with the line numbers.
- **A real value its target swaps out.** A selector, check or line that names a
  real value from the target's `replaceText` (rather than the invented one the
  take shows) fails once the swap runs, mid-take, after live steps may have
  changed the account. The driver refuses such a script, or its resolved
  selectors file, before Chrome starts, naming each line with the value masked;
  `author.mjs --check` warns about it. Comments are not checked, and a
  `"whole"` pair counts only as a whole quoted string.

**Pauses are checked against the measured lines.** A `say` does not block, so
the time from one line to the next is what the steps between them take. Where
only holds and quick steps (hover, click, scroll) separate two lines,
`author.mjs --check` compares that time with the measured length of the first
line's clip in the TTS cache. It warns when the next line starts more than 80 ms
before the first ends (the overlap `qa.mjs` tolerates), or after more than 3 s of
silence. A wait, page load, guard, card or typing between two lines makes the
time unknowable, so those pairs are skipped, as are lines not rendered yet: on a
fresh clone or in CI it says nothing.

**Popup checks that would wait in silence are flagged too.** An `if ... appears
within Ns` waits its whole timeout whenever the popup does not show, which is
most takes. `author.mjs --check` warns when 2.5s or more of that timeout would
have no line playing over it (a line plays over it when it started just before,
with only holds and quick steps between, and is long enough: measured, or the
author's estimate). The same 2.5s is where `qa.mjs` starts warning about a
still picture. Two takes failed on a silent opening this way. Put the check
right after a line, shorten its timeout, or let `AUTO_SPEED` speed it up.

**Start from the template.** `input/_template.flow` lists the header fields
(`name`, `description`, `target`, `intro`, `outro`) and the step shapes the
author understands. Copy it, fill it in, then ask Claude to author it:

```powershell
cp input\_template.flow input\my-feature.flow
# edit it, then ask Claude: "author a demo from input/my-feature.flow"
```

#### Natural-language selectors

Every selector kind above is a hardcoded handle onto the DOM, and that is the
most brittle thing in a script. `btn:` needs the text exact. An avatar button
flips between initials and an alt-named image. A redesign invalidates the lot.
And when the app writes its own copy — a model's answer, say — the wording is
different on every run, which is why the anchors in `feature.demo` had to be
rewritten to wait on *completion* rather than on text.

`ask` states the intent instead:

```
selectors:
  composer = ask "the message box at the bottom of the chat"
  results  = ask "the results table in the main answer area"
```

The concrete selector is found by driving the real app through the **Claude in
Chrome extension** — your browser, your session, no SSO ritual — and written to
a sidecar next to the script:

```powershell
node script.mjs ..\scripts\<name>.demo --intents   # what needs resolving
# then ask Claude: "resolve the selectors for <name>.demo"
```

```jsonc
// scripts/<name>.selectors.json
{
  "resolvedAgainst": "https://claude.ai/new",
  "selectors": {
    "the message box at the bottom of the chat": {
      "spec": "div[data-testid=\"chat-input\"]",
      "evidence": "contenteditable tiptap div, aria-label 'Write a message', 1 match, visible"
    }
  }
}
```

Keyed by the intent text, so renaming a selector or reordering the block does
not orphan a resolution. After a redesign, delete the stale key and re-resolve —
the `.demo` itself does not change.

**Resolution happens before the take, never during it**, and that is not a
preference. `driver.mjs` stamps narration cues at wall-clock time while the
screencast runs, so the take's timing *is* the video timeline: a model round
trip mid-run would land in the finished video as dead air, and no two takes
would cut the same way. Resolved up front, the take is deterministic and
full-rate, and the sidecar is a reviewable artifact rather than a decision made
live and forgotten.

An unresolved intent is a **compile error**, before Chrome is launched:

```
2 selector(s) still state an intent and have no resolution:
  composer = ask "the message box at the bottom of the chat"
```

That is deliberate. Guessing a selector from a description does not fail here —
it fails mid-take, after the browser is up and the recording has started, which
is the expensive place to fail.

Commands:

| Command | Does |
|---------|------|
| `beat <label>` | a comment marking the next beat |
| `card "Headline | Subhead"` | a section card announcing this beat: `cards.mjs` cuts it in where the beat begins (its page `open` before the first `say`, else just before that `say`) (the take itself is unchanged). In a trace, a beat's `card` field |
| `wait <sel> [within 15s]` | wait for something to appear |
| `wait <sel> gone [within 60s]` | wait for something to **disappear** — a spinner, a Stop button, a skeleton |
| `say "..."` | a narration line, timestamped here and voiced by `narrate.mjs`. Does not pause the flow |
| `click <sel>` | glide the cursor over and click (the driver first waits, up to 1s, for the element to stop moving, so it never fights a scroll the app is animating; then an element off the screen, or on it but covered by something else such as a message box, is scrolled into view; the same goes for a `hover`, `park` or `zoom`) |
| `hover <sel>` | glide the cursor over; compose frames the element in red |
| `park <sel>` | glide the cursor over without the red frame: for moves that only keep the cursor in place |
| `zoom <sel>` | a `hover` the camera zooms to as it does to a click, with nothing clicked in the app: for a still panel the narration walks through (a flow diagram, a timeline). Steps within `ZOOM_MERGE_MS` share one zoom that pans between them |
| `hold 2s` / `hold 800ms` | pause on camera |
| `type "text" into <sel>` | click the field and type at human pace (about 7 chars/s). End it `at <n> chars/s` (1-100) to set the pace, for a long request that would otherwise type for 20 s: each key is due at a fixed time, so the pace holds. In a trace, the step's `cps` field |
| `type "text"` | type at the caret, with no field: nothing is clicked or cleared (`type ... into` clicks the field and replaces its text). For a new line inside a long editor: click the line first. `at <n> chars/s` too; in a trace, a `type` step with `"atCaret": true` and no selector |
| `type secret <name> into <sel>` | same, with a value from the target's `secrets` (`at <n> chars/s` too) |
| `press Enter` / `key Enter` | a key press (`key` is an alias) |
| `scroll down [px]` / `scroll up [px]` | scroll (default 240) |
| `open /path` | navigate without clicking. `{name}` in the path is filled from the target's `secrets`, so an internal id stays in `.env`: `open /settings/members/{memberId}/permissions` |
| `login` / `logout` | sign in or out **on camera**, using the target's credentials |
| `if <sel> appears [within 20s]` … `end` | optional beat — consent screens, first-run tips |
| `note <text>` | a comment carried into the generated scenario as `// <text>` |

Header directive for where the take opens: `start: /path` overrides the
target's `startUrl` (one target serves many flows), and fills `{name}` from the
target's `secrets` just like `open`: `start: /chatbot/{agentId}/config`. The
`ready` selector is then waited for off camera on that page. A trace's
`startUrl` becomes this line when `author.mjs` writes the script.

Header directives for the title cards (read by `cards.mjs`, not the driver):

| Directive | Meaning |
|-----------|---------|
| `intro: Headline \| Subhead` | opening card; both lines appear and are read aloud |
| `outro: Headline \| Subhead` | closing card; a third part (`\| support@example.com`) adds a contact line, shown but not read aloud |
| `intro-avatar: avatar/x-intro.mp4` | a talking-head clip that voices the intro card from a round bubble beside its copy (see [Avatar cards](#avatar-cards)) |
| `outro-avatar: avatar/x-outro.mp4` | the same for the outro |

Comments start with `#` at the start of a line or surrounded by spaces, so
`css #search` keeps its id.

Compile it to look at, or hand-edit, the generated scenario:

```powershell
cd pipeline
node script.mjs ..\scripts\<name>.demo          # -> scenarios/<name>.mjs
node script.mjs ..\scripts\<name>.demo --print  # to stdout
```

It refuses to overwrite a scenario it did not generate (pass `--force`).

#### b. A scenario (`scenarios/<name>.mjs`)

Reach for this only when the flow needs real control flow — loops, branching
beyond `if <sel> appears`, anything computed. A `.demo` covers the rest and
compiles to a file exactly like this one.

A scenario exports `SEL` and `run(d)`, plus optional `APP`, `VIEWPORT`,
`PAGE_URL_MATCH`, `START_URL` and `TARGET` (a default target name). `APP` is
required only when no target supplies one. The whole skeleton:

```js
// scenarios/<name>.mjs
// Record with: cd pipeline/ && node driver.mjs ../scenarios/<name>.mjs

export const VIEWPORT = { width: 1440, height: 810 };
export const APP = 'http://localhost:3000';   // only if no target supplies one

// export const TARGET = 'local-app';         // default target for this flow
// export const START_URL = '/pricing';       // where the take opens
// export const PAGE_URL_MATCH = ['accounts.google.com'];  // only if the flow leaves the origin

export const SEL = {
  // The anchor the driver waits on before rolling camera. Prefer real content
  // text over a heading that renders before the data does.
  ready: '::-p-text(Express)',

  // Supply userMenu + logoutItem + loginHeading — here or via the target's
  // auth.selectors — and the driver puts the app in the state `auth.start`
  // asks for, off camera, before the take.
  // userMenu: 'btn:Jane Doe|JD',
  // logoutItem: 'btn:Log out',
  // loginHeading: '::-p-text(Welcome back.)',
};

export async function run(d) {
  await d.waitSel(SEL.ready, 15000);
  await d.hold(2500);

  // ...beats. d.say('...') records a narration cue at this moment.

  await d.hold(2000);   // end on a hold so the last zoom can settle
}
```

Recon the flow in a real browser first and note, for every click target, its
**exact** trimmed text or aria-label, and for every page a unique anchor text to
wait on. Verify each beat exists before writing it — a `btn:` spec that is one
character off just times out.

Selector specs:

- `btn:Exact Text|Alt` — matches `button` / `a` / `[role=menuitem]` /
  `[role=button]` by exact trimmed `textContent`, `aria-label`, or inner
  `img[alt]`. `|` separates alternatives.
- anything else — a puppeteer selector. `::-p-text(unique substring)` is the
  usual choice for hover and wait anchors.

Driver primitives:

| Primitive | Does |
|-----------|------|
| `d.hold(ms)` | pause on camera |
| `d.waitSel(spec, timeout)` | wait for a spec, throws on timeout |
| `d.waitGone(spec, timeout)` | wait for a spec to disappear, throws on timeout |
| `d.say(text)` | record a narration cue at this moment (non-blocking) |
| `d.appears(spec, timeout)` | same, but returns `true`/`false` |
| `d.hoverSel(spec, { frame })` | glide the cursor to a spec; `frame: false` skips the red frame |
| `d.clickSel(spec)` | glide, pause, click |
| `d.type(spec, text, { cps })` | click a field and type at human pace, or `cps` characters a second |
| `d.key(name)` | press a key |
| `d.wheel(px)` | scroll (positive = down) |
| `d.open(path)` | navigate, relative to the app |
| `d.race({key: spec}, timeout)` | first spec to appear wins; returns its key |
| `d.login()` / `d.logout()` | sign in/out on camera with the target's credentials |
| `d.creds()` | `{username, password}` from the target, throws if unset |
| `d.secret(name)` | a value from the target's `secrets` |

Pace beats at 1–2.5s holds with hovers on rows. **Every click becomes a zoom
region downstream**, so a click you do not want zoomed is better expressed as a
hover.

Flows run against live data: never click anything that creates, modifies or
deletes unless the flow explicitly asks for it.

If `SEL` contains `userMenu` + `logoutItem` + `loginHeading` — directly, or via
a target's `auth.selectors` — the driver puts the app in the state
`auth.start` asks for before the take. Without them it waits on `SEL.ready`.

### 3. Record

```powershell
cd pipeline
node driver.mjs ..\scripts\<name>.demo --target <name>     # script
node driver.mjs ..\scenarios\<name>.mjs --target <name>    # scenario
```

`--target` is optional: the driver also honours `DEMO_TARGET`, a `target:`
header in the script, or a `TARGET` export in the scenario. A script is compiled
to `out/generated/<name>.mjs` on the way in, and the path is printed.

A Chrome window opens and runs the flow (roughly flow length + 15s). Writes
`out/frames/`, `out/frames.json`, `out/actions.json`. `actions.json` holds the
cursor samples, the narration cues, every wait, and the box of each element a
hover, click or type acted on (`targets`), which compose frames in red.

**A fresh frame after every wait.** The screencast sends a frame only when the
page repaints, and a page that has finished loading may not repaint until
something moves: one take kept a spinner on screen for 3.6s after the rows had
loaded. So when a `wait` (or `wait ... gone`) resolves, the driver nudges the
mouse 1px and back and forces a repaint: one 1px, all but transparent pixel in
the bottom-right corner (it never takes a click) stays on the page and changes
shade on every nudge. Adding a pixel and removing it again could leave the page
exactly as it was if no frame was captured in between. The cursor in the video
does not move: it is drawn from the logged samples.

`--preflight` opens the start page in the recording profile, checks it is
signed in and ready to record, closes Chrome and exits 0 or 1, with no take
(`build.mjs` runs it for every part first; see *Checked before anything
records*). `--checks <json>` adds a part's look-only account checks to it.

The driver also logs each popup check (`if ... appears`) in `actions.json`
`waits` as a `guard`, with its timeout and whether the popup showed:
`AUTO_SPEED` fast-forwards the silent time it spends, and `qa.mjs` names one that
waited its whole timeout in silence.

### 4. Assemble and inspect

```powershell
node assemble.mjs
```

Writes `out/raw.mp4`, `out/raw.mp4.cursor.json` and
`out/raw.mp4.highlights.json` (the element boxes, on the video's clock). Boxes and
cursor positions are normalised by the size of the captured frames, which can
differ by a few pixels from the viewport the driver logged (it warns when they
do); normalising by the logged size drew every red frame off target. It prints the largest
inter-frame gaps — the video freezes there. Frames the screencast stamped
earlier than the frame before them are dropped (it prints how many): kept,
each one pushed the rest of the picture later than the narration, up to 3s by
the end of a take. Spot-check beats:

```powershell
ffmpeg -ss 12.5 -i ..\out\raw.mp4 -frames:v 1 ..\out\f.png
```

### 5. Shorten the long waits (automatic, or by hand)

**Automatic: `AUTO_SPEED=<factor>`.** The driver logs every wait the flow makes
— an `open`, a `wait ... `, a `wait ... gone`, and the time a popup check
(`if ... appears within Ns`) spends looking, with its timeout and whether the
popup showed — with its real start and end in `actions.json`. So a popup check
can stay a safe, non-fatal guard and still not cost its whole timeout in the
video. With `AUTO_SPEED` set, `assemble.mjs` plays every wait of at
least `AUTO_SPEED_MIN_MS` (default 2000) that has no narration over it at
`<factor>`:

```powershell
$env:AUTO_SPEED='10'; $env:OUT_NAME='cut.mp4'; node assemble.mjs
# auto-speed x10: 4.9-8.4s, 36.2-43.0s
```

A range never covers a line: it starts only after the previous line has
finished speaking (its real length from the TTS cache, or the author's slow
estimate before narration exists) and ends before the next starts, so speeding
the picture cannot pull two lines onto each other. Hand-written `SPEEDS_MS` and
`CUTS_MS` win where they overlap. A page load that took 22s on the day costs
about two seconds of video. Takes recorded before the driver logged waits have
none; re-record them.

**By hand** — for a stretch you want dealt with *before* zoom regions are
derived from it.
Routine dead air does not belong here: step 9 finds and removes it automatically
once the narration is on the timeline, and knows the difference between an empty
pause and a shot the voiceover is playing over. This step is for the two things
step 9 cannot judge.

**Prefer `SPEEDS_MS`.** It keeps every frame and plays the span faster:

```powershell
$env:SPEEDS_MS='[[30000,138000,15]]'; $env:OUT_NAME='cut.mp4'; node assemble.mjs
```

**Ranges are on the capture clock:** milliseconds from the take's first frame,
before any cut, speed-up, tightening or card. A time read off a finished video
is on another clock (the intro card alone moves it by several seconds), and a
range written from one landed about 5s early and made two voices overlap. Map
it back first:

```powershell
node timemap.mjs ..\out\<name>\<part>\final-narrated-tight-carded.mp4 1:23.4
# final-narrated-tight-carded.mp4               1:23.40  (83.400s)
# final-narrated-tight.mp4                      1:17.15  (77.150s)
# ...
# capture clock (SPEEDS_MS, CUTS_MS)            84310 ms
```

Every stage that moves time writes a map beside its output
(`<output>.timemap.json`: the stretches of its source it kept, with their
speed and where they start): `assemble.mjs` (capture to take), `tighten.mjs`
and `cards.mjs`. compose, narrate and inserts keep their input's clock.
`timemap.mjs` follows the maps back, says when a moment falls in a card or a
dissolve (no take behind it), and says when a take was assembled before the
maps existed. A joined video is not mapped: read the time off the part's own
video.

**`CUTS_MS` drops the frames outright.** Right for something with no content —
a redirect spinner, a misfire in the take:

```powershell
$env:CUTS_MS='[[4200,7300]]'; $env:OUT_NAME='cut.mp4'; node assemble.mjs
```

The difference matters more than it looks, and the case that proves it is a
model writing an answer. That wait is long — two minutes here — but it is not
empty: the answer arriving *is* the payoff of the demo. Cut across it and the
viewer lands on a finished table having never seen it appear, which is a worse
video than the one with the wait still in. Fast-forwarded at 15x the same span
costs eight seconds and reads as a deliberate fast-forward.

Both go through one `warp()` that moves frames, cursor telemetry and narration
cues together. Always shorten in the assembler, never with editor trims —
otherwise the three drift apart.

**A cut resumes on the page as it stood at the cut's end.** The screencast
sends a frame only when the page changes, so the first frame after a cut can be
seconds away. `frames.mjs` keeps the newest frame inside each cut and places it
at the cut's end; without it the last frame *before* the cut stayed up across
the seam until the page next changed (10 s on one take), and a scroll made
inside the cut never showed.

### Frame patches

A take that is already recorded can still show something that must not reach
the screen: an avatar photo, a contact's real number, an account-named item the
target's `replaceText` missed. Instead of re-recording, paint an invented value
over it on the raw frames: set `FRAME_PATCHES` in the manifest's `env` to a spec
file (repo-relative). The patches are drawn before `compose.mjs` zooms and pans,
so they move with the picture.

```json
{ "fonts": { "InterM": "brand/fonts/extras/ttf/Inter-Medium.ttf" },
  "patches": [
    { "note": "contact phone", "refMs": 92495, "box": [1257, 466, 106, 13],
      "draw": [ { "rect": [1256, 464, 110, 17], "fill": "#ffffff" },
                { "text": "+1 805 555 0163", "at": [1259, 478], "font": "13px InterM", "color": "#111111" } ] } ] }
```

- `refMs` (capture clock, like `CUTS_MS`) names a frame that shows the real
  value; `box` (capture px) is the area compared with it. A patch is painted
  only on frames whose box still matches the reference (mean RGB difference up
  to `maxDiff`, default 10), so it follows the value on and off screen by
  itself: a page change, a scroll, a load. `fromMs`/`toMs` narrow it further.
- `draw` is painted in order: `rect` and `circle` with a `fill` (a colour, or
  `"sample"`: the frame's own pixel at the box's top-left or at `sampleAt`), and
  `text` at a baseline (`at`) with a canvas `font` from the registered `fonts`.
- A value that also shows dimmed (under a dialog's overlay) needs a second patch
  with a reference frame from that state and dimmed colours.
- Patched frames go to `<take>/patched/`; the take is never changed. The log
  says how many frames each patch painted, and names one that matched none.
  The spec file is one of the assemble step's inputs, so `build.mjs --resume`
  assembles again after it changes.
- A value can sit in a different place on another page or for a frame or two
  while a page changes (a sidebar a few pixels higher): give each position its
  own patch, and scan every frame for one the patches missed before a build.
- Measure boxes and colours on the frames themselves, and look at patched stills
  before a full build: invent values by the same rules as `replaceText`.

**Finding the ranges.** The gap report only sees a *frozen* screen, so it will
not find a generation wait: streaming text is motion. Read the cue spacing in
`out/*.narration.json` instead — a 100s hole between two cues is a wait, and its
bounds are roughly `previous cue end` to `next cue start`.

### 6. Generate zoom regions

```powershell
node project.mjs
```

Writes `out/<take>.recordly`, named after the script the take ran
(`scripts/acme-tour.demo` -> `acme-tour.recordly`; `driver.mjs` stores
the name in `actions.json`, and a take recorded before that falls back to
`demo.recordly`) — one zoom region per click cluster (clicks under
2.5s apart merge; `ZOOM_MERGE_MS` sets another gap, e.g. `7000` for a panel
whose clicks sit a few seconds apart, so the view pans instead of zooming in
and out at every click; a zoom never spans a page open, read from
`<take>.opens.json`, which `assemble.mjs` writes), derived from the cut telemetry. Review the printed regions
and hand-edit the JSON if framing needs it, e.g. a region crossing a cut
boundary or focus too tight on a corner. Explicit regions beat any auto-zoom.
`CURSOR_SPEED` (default 1; the driver) scales how fast the pointer glides: 1.2
is 20% quicker.
`ZOOM_RAMP_MS` (default 500) and `ZOOM_PAN_MS` (default 700) set how long the
camera takes to zoom in or out and to pan between points; `project.mjs` writes
them into the project's `frame`, which `compose.mjs` reads. Longer reads calmer.

Each region carries a `focusTrack`: every click position in the cluster, not
just the last. A merged region can span clicks far apart on screen, and the
compositor pans between them instead of framing only the final one.

### 7. Compose

```powershell
node compose.mjs
```

Defaults to `out/<take>.recordly` and writes `out/final.mp4`. Override with
`node compose.mjs <project.recordly> -o <output.mp4>`.

This is the step that replaces Recordly. It renders every frame itself:

- **Zoom and pan** — each region eases in over ~500ms, holds, eases out. Focus
  is clamped so zooming never reveals the background behind the video. Within a
  held zoom the view pans between click positions, timed off the telemetry so it
  travels *with* the cursor rather than jumping after it.
- **Cursor** — synthesized from `*.cursor.json`, so the capture needs no real
  cursor. Arrow and pointing-hand variants, with a click ripple and a slight
  press. Drawn at constant size in output space, clipped to the window.
- **Highlight** — a red rounded rectangle around the visible part of the
  element each hover, click and type acts on (the driver hit-tests the box, so
  a table running under a side panel is framed only where it shows, and the
  cursor aims at that part), from `*.highlights.json` (assemble writes it from the
  boxes the driver measured). When the element is bare text inside a box of its
  own (a label in a field, a name in a list row, menu item or option), the frame
  surrounds that box instead (the nearest row-like or bordered, filled or
  shadowed ancestor within five levels, at most four lines tall), so it never
  cuts through the text or the box's border; the cursor still aims at the
  element. A click is framed from the moment the cursor
  arrives until the button is released (it often closes its card or dialog), and at least
  600ms on screen: a click in a sped-up stretch starts its frame earlier, never after the
  release and never before the frame before it has faded; a typed field for the whole typing (re-measured after each key, so the frame grows with an input that wraps), and
  a hovered element, which is how a trace points at what the next line is
  about, until the flow does something else, capped at `HIGHLIGHT_HOLD_MS`
  (default 4000). `HIGHLIGHT_SKIP_MS` (manifest `env`, capture-clock ranges like
  `CUTS_MS`, e.g. `[[134000,135500]]`) leaves out every frame whose element was
  hovered or clicked inside a range: a label framed without its row, or a
  frame on something no line is about, fixed without a re-take. It fades in and out, follows the zoom and pan, and sits
  under the cursor. `HIGHLIGHT=0` turns it off, `HIGHLIGHT_COLOR` sets the
  colour (default `#E5322D`). Takes recorded before 2026-10-28 have no boxes,
  so they render without it: re-record to get it.
- **Window frame** — the video inset with padding, rounded corners, a drop
  shadow, over a gradient background.

Frames stream ffmpeg → canvas → ffmpeg; nothing intermediate hits disk. Expect
roughly **4-5x the video's length** at 1080p60 — measured here at 77s for a 20s
clip, 387s for 95s, and 1490s for 300s (~14 composited frames/sec). Budget for
it: anything over about two minutes of video will outlast a 10-minute shell
timeout, so run this step in the background.

Tune the look via an optional `editor.frame` block in the project file — all
fields optional:

```json
"frame": {
  "padding": 64,
  "radius": 16,
  "shadow": true,
  "background": ["#232a3b", "#0d1017"],
  "rampMs": 500,
  "panMs": 700,
  "cursor": { "show": true, "scale": 1 }
}
```

Env overrides: `NO_FRAME=1` (bare video, no padding/rounding/shadow),
`PADDING=<px>`, `X264_PRESET`, `X264_CRF`, `HIGHLIGHT=0`, `HIGHLIGHT_COLOR`.

Zoom `depth` maps 1–5 to 1.25×, 1.5×, 1.75×, 2×, 2.5×; `project.mjs` emits
depth 3.

### 8. Narrate (optional)

`say "..."` lines in a script become timestamped narration cues. Render and mux
them onto the composed video:

```powershell
node narrate.mjs                 # out/final.mp4 -> out/final-narrated.mp4
node narrate.mjs --dry-run       # print cue times only, no audio, no API calls
```

Anthropic has no text-to-speech API, so this calls a third party. The provider
is chosen by `DEMO_TTS`, else by whichever key is set — `ELEVENLABS_API_KEY`
(best voice quality) or `OPENAI_API_KEY` (cheaper, close). Keys resolve through
the same path as every other credential: your shell or `/.env`, never a
committed file. Pick a voice with `DEMO_TTS_VOICE`. With `DEMO_AVATAR` on, the
avatar's voice (`DEMO_AVATAR_VOICE`, ElevenLabs) takes precedence over both, so
the walkthrough matches the presenter on the cards; `DEMO_TTS_VOICE` keeps the
premium voice for when it is off.

Why cues are timestamped at record time rather than authored on a timeline:
beat length varies per run — an assistant thinking, a slow query — so a
narration timeline written in advance drifts. `assemble.mjs` puts cues through
the same cut/shift maths as the cursor telemetry, so `CUTS_MS` moves the voice
with the picture instead of desyncing it.

**Where to put a `say`.** `wait <sel> gone` blocks for however long the app
takes, so ordering alone cannot place a line *during* that wait. The pattern
that holds up:

```
beat 15 - Totals land
  say "Credit usage for the month, split by category."              # process line
  hold 6s
  say "A third question, a third endpoint - credit usage analytics."  # covers the wait
  hold 6s
  say "Messages, textbot, calls - all itemised."                    # still covering it
  wait @generating gone within 240s
  say "Ninety-eight credits for August, against 650 in July."       # result line
```

A *process* line goes right after the action, describing what is happening. A
*result* line goes **after** `wait ... gone`, so it fires exactly when the
answer lands — self-syncing to however long the work actually took, instead of
a fixed offset that breaks on the next run. Between them, budget roughly one
more line per 6s of expected wait, spaced with `hold`.

**Leave nothing over a `wait`, a `hold` or a `type`.** This is the placement
mistake that survives every later stage. A beat whose last `say` sits *before*
its `wait ... gone` leaves the tail of that wait, the `hold` after it, and the
typing of the next question with no voice on them at all. Two such beats in this
demo produced 11.6s and 11.1s of digital silence — the longest stretches in the
video by a factor of two, and the reason the pattern above now has a line in the
middle rather than a bare `hold 1500ms`.

Do not expect step 9 to rescue it. `tighten.mjs` removes runs that are frozen
**and** silent, and a screen streaming an answer, or a question being typed, is
not frozen. Silent-but-moving is invisible to it by design, so the only place
that dead air can be fixed is here, in the cue placement.

The other half of the same guard: a `hold` before `wait ... gone` is what stops
the wait firing before the element appears, so a longer hold with a line on it
does that job as well as a bare short one. Put two lines too close together and
`narrate.mjs` warns that they overlap; separate them with a `hold` longer than
the first clip.

**Levels.** Three things sit between the provider's output and the mix, because
speech that is merely normalised still does not sound even:

1. **The breath is trimmed off the front of each clip.** TTS does not start on
   the word — it starts on 100-160ms at -50 to -85 dB. Cued at its file start,
   the line begins with something barely audible and only then speaks, which is
   heard as the narration fading up, and it survives any amount of loudness
   normalisation because normalising a breath just gives you a louder breath.
   The head is measured in 20ms RMS windows (not `silenceremove`, which decides
   on peaks and keeps it) and the line is cued on its first word. Derived from
   the cached mp3, never in place of it, so changing `TTS_ONSET_DB` re-derives
   from disk and re-bills nothing.
2. **Every clip is levelled before the mix.** Providers do not return lines at a
   consistent level: measured here, ElevenLabs spans 4.1 LU across one script
   (-18.6 to -22.7 LUFS), worst on the short lines. Each clip is measured and
   put on `NARRATION_PREMIX_LUFS` (default -20) with a *static* gain. Static
   rather than a second `loudnorm`, because a per-clip dynamic pass rides the
   syllables inside a line and is audible on one that opens loud and tails off.
   `narrate.mjs` prints the spread it found and every clip it moved by 1.5 dB or
   more.
3. **The track is then set to -16 LUFS** by `NARRATION_FILTER` — `speechnorm`
   (which lifts soft line openings level with the body of the take) followed by
   `loudnorm` with true peak under -1.5 dB.

The order is the point, and 2 is not redundant with 3. A dynamic pass over the
finished mix sets the level of the *track*; it cannot set the level of a *line*.
A quiet line inside a well-levelled track stays quiet relative to its
neighbours, which is heard as the narration dropping away for a sentence and
coming back — the same symptom as the dead air above, from an unrelated cause.
Levelling has to happen per clip, before the mix.

Both filters leave digital silence alone — there is no noise floor between lines
to lift — so `tighten.mjs` can still find the silent stretches afterwards.

**Editing cues by hand.** `out/*.narration.json` is a plain `[{atMs, text, leadAtMs?, leadEndMs?}]`
list (`leadAtMs` / `leadEndMs`: when the line's beat started and finished
opening its page, for section cards) — the same escape hatch as hand-editing zoom regions. Adding or moving a
line there avoids a whole re-record, which matters when a take is expensive
(here, four messages to a live account). Re-run `narrate.mjs` and only changed
lines re-render. Keep the script in sync afterwards, or the next re-record
loses the edits.

Clips are cached in `out/tts/` keyed by provider+voice+text, so re-cutting or
re-composing costs nothing and re-bills nothing. The video stream is copied, not
re-encoded, so this step takes seconds. `narrate.mjs` warns when one line runs
into the next, or when narration outlasts the video.

| Env | Default | What it does |
|-----|---------|--------------|
| `DEMO_TTS` | key-dependent | `elevenlabs` or `openai` |
| `DEMO_TTS_VOICE` | provider default | voice **ID**, not name |
| `TTS_PRONOUNCE` | none | JSON `{"Shown": "Spoken"}`: whole words the voice says differently from how cards and lines spell them, e.g. `{"Acmemsg": "Acme Message"}`; applies to every line and card |
| `DEMO_AVATAR` | off | `on` or `off`; any other value is an error. On: avatar clips voice the cards and `DEMO_AVATAR_VOICE` reads the narration |
| `DEMO_AVATAR_VOICE` | — | the avatar's ElevenLabs voice **ID**; required while `DEMO_AVATAR` is on, ignored otherwise |
| `TTS_ONSET_DB` | `-34` | level that counts as speaking, for the breath trim |
| `NARRATION_PREMIX_LUFS` | `-20` | common level every clip is put on before the mix |
| `NARRATION_FILTER` | `speechnorm=e=3:r=0.0008:l=1,loudnorm=I=-16:TP=-1.5:LRA=11` | the master chain over the finished mix (also `voiceover.mjs`'s track) |
| `TTS_CACHE_DIR` | `out/tts` | where voiced lines are cached; the tests point it at a seeded temporary folder |
| `TTS_MODEL` | `eleven_multilingual_v2` | the ElevenLabs model every line is spoken with (`eleven_v3` is the expressive one) |
| `TTS_STABILITY` | `0.5` | 0-1: lower gives a broader emotional range, higher a more even read |
| `TTS_SIMILARITY` | `0.75` | 0-1: how closely the voice sticks to its original |
| `TTS_STYLE` | `0` | 0-1: more of the voice's own style (ElevenLabs notes it can add latency) |
| `TTS_SPEED` | `1` | 0.5-2: slower or faster speech |
| `TTS_CONTEXT` | off | `on` sends each line with the lines around it, so sentences voiced one at a time sound like one read. Leave it off for explainers: measured 2026-11-29, ElevenLabs then starts the next line inside the clip, so 9 of 25 joins ended in a cut-off fragment (a click) and some lines lost their first consonant |
| `ELEVENLABS_API_BASE` | `https://api.elevenlabs.io` | where the ElevenLabs calls go; the tests point it at a local stand-in |
| `TTS_TONE_SETUP`, `TTS_TONE_HIGHLIGHT` (any `TTS_TONE_<NAME>`) | none | a named tone: `key=value` pairs (`model`, `stability`, `similarity`, `style`, `speed`) read over the base settings for a script section marked `{tone=<name>}`, e.g. `stability=0.35,style=0.35,speed=1.04` |

#### Expressive voices

Each video can have its own voice and delivery. Set them in its manifest's
`env`: `DEMO_TTS_VOICE` for the voice, and the `TTS_*` settings above for how
it reads (for a livelier read, try `TTS_STABILITY` 0.35-0.45 and `TTS_STYLE`
0.2-0.3, then listen; too low and sentences stop sounding alike). The model and
the settings are part of a line's cache key whenever they differ from the
defaults, so a change re-voices the lines once and is never mixed with clips
voiced the old way; at the defaults the keys are the ones lines always had.

To make a voice, `voice-design.mjs` asks ElevenLabs for three previews reading
the video's own script, saves them to listen to, and creates the one picked:

```powershell
node voice-design.mjs design --script ..\explainers\x\script.md --sections path,brand -o ..\out\voices\x\design-1 `
  --description "Native American English. Female, mid-20s. Studio quality. Persona: friendly product educator. Emotion: warm, upbeat, confident. ..."
node voice-design.mjs remix --script ... --description "warmer, livelier, slightly brisker" -o ...   # change a voice you own
node voice-design.mjs create ..\out\voices\x\design-1 --pick 2 --name "Warm educator"            # prints the manifest line
```

**Tone per step.** A script section can carry a tone (`## brand {tone=setup}`;
a storyboard section's `"tone"`), and `voiceover.mjs` voices its sentences with
`TTS_TONE_<NAME>` over the base settings: a calm, even read for setup steps and
a brighter, more engaged one for a feature that saves time. Every tone a script
names must be defined, or the voicing stops before the first call; `timing.json`
records each section's tone. Measured on one voice (2026-11-29), setup at
`stability=0.55,style=0.1,speed=0.97` and highlight at
`stability=0.35,style=0.35,speed=1.04` made the highlight about 4% brighter and
0.6 LU louder than the setup it follows, where one setting for both read them
alike; push the two apart for a stronger shift, and listen.

Remix keeps a voice and changes what you describe, but only for your own
(designed or cloned) voices: a library voice is refused, so design one in its
image instead. Designing bills only the preview text, once for the three.
`--model eleven_ttv_v3` designs for the expressive model; check one sentence
still returns word times before an explainer uses a new model.

### 9. Take the dead air out

```powershell
node tighten.mjs                 # out/final-narrated.mp4 -> out/final-narrated-tight.mp4
node tighten.mjs --dry-run       # print the segment plan, write nothing
```

A recording of a real app is mostly waiting: a request in flight, a `hold`
running longer than the line it was covering, and the take rolling on for
seconds after the last thing happens. On the first pass of this demo that was
**53s of a 116s video**, including a 7.7s frozen tail after the closing line.

A stretch is treated as dead only when the picture is **frozen and the audio is
silent**. Either signal alone is wrong: a frozen screen under a narration line
is the shot that line is playing over, and cutting it truncates the voiceover.

The corollary catches people out, so it is worth stating plainly: **silence over
a moving screen is not dead air to this stage.** An answer streaming in, or a
question being typed, keeps the picture alive, so a long unnarrated stretch
there passes through untouched however long it is. That is a cue-placement
problem and it is fixed in step 8, not here.

That is also why this runs *after* `narrate.mjs` rather than before. The audio
has to be on the timeline for silence to mean anything, and because both
streams are then cut together, nothing can drift — unlike the manual `CUTS_MS`
in `assemble.mjs`, where the cursor telemetry and narration cues have to be
re-mapped by hand to match.

Interior dead runs are played fast rather than excised, keeping at least
`--keep` of screen time, so a pause still reads as a pause. The trailing run is
trimmed to `--tail`. Every seam is a crossfade, not a cut.

**Where a seam is allowed to sit, and why it is the whole correctness argument.**
Every seam sits a full crossfade *inside* the dead run, never on its edge.

A dead run begins where the silence begins and ends where speech resumes. So the
audio immediately outside either edge is, by construction, narration — and a
crossfade placed on the edge reaches `--xfade` past it and fades that narration
in or out. Result lines suffer worst: a result line starts the instant
generation finishes, which is exactly where a dead run ends, so the line's own
first word is what gets faded up from nothing. Zoom moves fail the same way,
because a zoom is triggered by a click and the screen goes still right after it —
the ease-in and ease-out sit against the run's edges and get dissolved away,
turning a considered move into a snap.

Inside the run there is nothing to damage: frozen picture, silent audio, so the
seam is invisible and inaudible and the pause simply gets shorter.

Zoom regions are read from `<take>.recordly` and subtracted from the dead runs
outright. **Typing and streaming text** are too: slow typing and a streamed
answer change the picture so little that the freeze detector calls them frozen,
and a seam's crossfade over them blends two versions of the text into ghost text
(five takes had it). `assemble.mjs` writes where they are on the take's clock
(`<take>.activity.json`): every `type`, and every `wait ... gone` that starts
within 3s of typing ending, the answer to a request just typed (a spinner wait
elsewhere can still be cut). Then a **placement check** re-verifies every seam
against the detected silence, the zoom list and the changing text, and refuses
to write if one is over any of them.

**The cut list.** Besides `final-narrated-tight.mp4.timemap.json`, tighten
writes `final-narrated-tight.mp4.seams.json`: every seam on its source's clock
and on its own. `cards.mjs` adds `cards/seams.json`, the same seams on the
carded video's clock, which is where a review looks for ghost text. That check
is not belt-and-braces: this failure produces a clean file of an entirely
plausible length, so nothing catches it except watching the video.

| Flag | Default | What it does |
|------|---------|--------------|
| `--min` | `3.0` | shortest dead run worth acting on, seconds |
| `--keep` | `1.4` | screen time left where a dead run was |
| `--speed` | `3` | top playback rate through a dead run |
| `--tail` | `2.5` | screen time left after the last thing that happens (`TIGHTEN_TAIL_S` sets it from a manifest's `env`) |
| `--xfade` | `0.6` | seam length (`TIGHTEN_XFADE_S` sets it from a manifest's `env`) |
| `--freeze` / `--silence` | `-50` / `-40` | detector noise floors, dB |

Every default here errs toward leaving the video alone, because the failure mode
of this stage is squeezing too hard, and it does not announce itself — the
output is simply a video that feels rushed.

`--min` is 3.0s rather than half a second because the pause between two spoken
lines is not dead air; it is the beat the viewer reads the answer in. At 0.9s
this demo lost 46% of its runtime and the answers became unreadable.

`--keep` and `--speed` decide how hard the squeeze is. A pause cut to 0.8s at 5x
does not read as a pause, it reads as a jump; 1.4s at 3x still breathes. `--keep`
also caps the dissolve — a seam cannot exceed half the segment it lands in, so a
short `--keep` quietly forces hard cuts no matter what `--xfade` says. It is
floored at 0.3s for that reason.

Check `--dry-run` before committing to a render.

### 10. Intro and outro cards (optional)

```powershell
node cards.mjs --script ..\scripts\<name>.demo
```

Renders branded title cards and joins them onto the video, writing
`out/<name>-carded.mp4`. With no path given it takes the newest stage that
exists — tightened, else narrated, else composed — so the usual output is
`out/final-narrated-tight-carded.mp4`. Copy comes from the script's `intro:` / `outro:`
headers (`Headline | Subhead`, plus an optional `| contact` line shown under the
subhead and not voiced). Both cards are voiced with the same TTS provider
as the narration; `--no-voice` makes them silent. Card length follows the
voiceover, with a floor of 5-6s.

**Card voices sit at the narration's level.** The narration track is set to
-16 LUFS as a whole; one `loudnorm` per short card clip misjudges it, and on the
cached card voices of three videos it left them spread over 3-3.5 LU. So each
card voice (intro, outro, section cards, and an avatar clip's own audio) is
measured once through the very chain it is rendered with, and takes a static
gain to -16 LUFS (at most 12 dB) behind a limiter holding the true peak under
-1.5 dB. On the same voices: -16.0 to -16.2 LUFS. `cards.mjs` prints each gain.
A `NARRATION_FILTER` set in the environment is applied as it is instead.

#### Avatar cards

A presenter avatar can read the intro and outro instead of the TTS voice. The
title card stays as it is and the presenter talks from a round bubble in its
bottom-right corner, never full screen. ElevenCreative (ElevenLabs) avatars have no API yet, so each clip is
made by hand:

1. Run cards.mjs once with the header pointing at a file that is not there yet.
   It stops and prints the exact line the avatar must say: `Headline. Subhead`.
   The contact line is never spoken.
2. In ElevenCreative, Image & Video > Avatars, paste that line as the script,
   generate, and download the MP4 to the path in the header. Any shape works:
   the clip is cropped square to the bubble, centred across and biased to the
   top of a tall clip, so keep the face centred with some headroom.
3. Re-run. The clip's own audio is the voice, levelled like the narration. The
   card copy, contact line included, moves left to make room for the bubble.

`avatar/` is gitignored: a clip is a real person's face and voice. Flags
`--intro-avatar` / `--outro-avatar` override the headers. In a trace, set
`introAvatar` / `outroAvatar` and `author.mjs` writes the headers.

The avatar is optional and off by default. It runs only with `DEMO_AVATAR=on`
(in `.env`, the shell, or a manifest's `env`). Then the clips voice the cards
and `DEMO_AVATAR_VOICE` voices the narration, taking precedence over
`DEMO_TTS` and `DEMO_TTS_VOICE`. Off, a script that names clips renders plain
cards in the `DEMO_TTS_VOICE` voice, and the clips are ignored.

Every brand asset comes from `brand/`, and only from there — there
is no flag to point elsewhere. `brand/StyleGuide.txt` drives the look:

```
Brand Blue: #2563eb
Brand Green CTA Button: #16a34a
Headlines: Inter Display
Body Text: Inter
```

The blue is the card. Two ways to get this wrong, both of which leave the
style-guide hex as an ingredient nobody can see: mix it down into a near-black
navy, or run a gradient off it immediately so `#2563eb` survives on the top row
of pixels and nowhere else. So the top 55% of the card is the hex flat and
unmodified — sample it anywhere up there and you get `#2563eb` back — and only
below that does it deepen. The accent rule is the CTA green verbatim.

The same blue is the mat the browser window sits on for the whole demo
(`compose.mjs`), which is where most of the runtime actually is. Both stages
read `StyleGuide.txt` through `brand.mjs`, so the two cannot drift apart.

Headlines are set in the headline font, subheads in the body font. Fonts resolve
from `brand/*.ttf|otf` (or
`brand/fonts`) first, then from installed system fonts; if neither has them,
the card falls back to a system sans and prints a warning — so a card in the
wrong typeface never passes silently. Editing `StyleGuide.txt` restyles the
cards without touching the code.

Cards are drawn with `@napi-rs/canvas`, not ffmpeg `drawtext`: real layout
control, and the white logo composites with its alpha over the gradient. The
layout is measured then centred, so a long headline stays balanced.

The join **crossfades** (`xfade` + `acrossfade`, 0.75s, `CARD_XFADE` to change),
so the card dissolves into the demo. It used to fade the card out to black and
then cut in — which reads as two videos stapled together, with a black flash on
the seam. Only the outer edges fade to black now: the open of the intro and the
close of the outro.

**Section cards.** A beat that opens with `card "Headline | Subhead"` gets a
card of its own, cut into the body where the beat begins: at the page `open`
before the beat's first `say` (the cue's `leadAtMs`, written by `assemble.mjs`),
so the new page appears after the card rather than before it (if the open
starts while the previous line is still being spoken, the card waits for that
line to end), and the take resumes after the card once that open has
finished (`leadEndMs`), so the previous screen never shows again; a beat with no
`open` before its line gets the card just before that line. The cue time is
mapped through `final-narrated-tight.mp4.timemap.json`
(written by `tighten.mjs`, read by `timemap.mjs`), and the card goes in where
the audio is quiet: the dissolve into it (0.5s, `CARD_SECTION_XFADE`) takes the
end of the previous beat, and the dissolve out finishes before the line starts.
The headline is voiced; the card holds for at least 3s. A card whose line is the take's first goes straight after the intro, so the opening load plays after it rather than flashing between two cards. `--no-sections` leaves
them out. Their spans in the output go to `cards/sections.json`, which `qa.mjs`
reads so a still card is not judged a frozen screen. Nothing changes in the
take, so cards can be added to a recorded take with `build.mjs --no-record`.

It is filter-based, not the concat demuxer — the cards and the composed video
are encoded separately, and the demuxer silently corrupts joins when parameters
differ. That re-encodes the body once; it is the only step that does, and it
takes well under a minute.

Override without touching the script with `--intro` / `--outro`, or point it at
a different video: `node cards.mjs out/final.mp4 -o out/x.mp4`.

#### Diagrams

A diagram explains what no screen shows: a flow, an architecture, the steps of
a feature, a small bar chart. Write a spec in `diagrams/<name>.diagram.json`.
The format is at the top of `pipeline/diagram.mjs`, and
`diagrams/example-booking.diagram.json` is a working one. Render it to check:

```powershell
node diagram.mjs ..\diagrams\example-booking.diagram.json -o ..\out\diagrams   # a PNG per step
node diagram.mjs --icons calendar                                              # icon names
```

- **Nodes** are boxes, pills or circles with a label and a Lucide icon (1,854
  of them, in `pipeline/vendor/lucide`). **Edges** are arrows with an optional
  label, dashed or bent. **Groups** draw a dashed frame round some nodes. A
  **chart** draws bars.
- **Layout** `right` (the default) or `down` ranks the nodes along the flow,
  sizes each column by its widest box and each gap by its widest arrow label,
  and scales the whole flow down (to 60%) until it fits. `grid` fills cells, and
  `manual` takes each node's `x` and `y`.
- **Steps:** a node, edge, group or chart with `step: n` appears from step n.
  Positions never move between steps, and a group grows with its members.
- **Theme** `light` (the default) or `brand` (white on the brand blue). Colours
  and fonts come from the style guide, like the cards.

To show one in a video, name it in a part's `inserts`. It becomes one
full-frame image per step, dissolving from one to the next after the card:

```jsonc
"inserts": [{ "section": "How it works", "images": [{ "diagram": "diagrams/x.diagram.json" }] }]
```

The **diagram agent** (`.claude/agents/diagram.md`) writes a spec from a brief,
renders it, checks every step's image and returns the inserts entry.

#### Explainer videos

An explainer is a video made of diagrams that build themselves while the voice
explains: arrows draw along their path, boxes pop in, a group's band grows round
each member as it arrives, a badge pops onto a box, and a list ticks off item by
item. It is authored the way a recording is:

```
input/<name>.flow                      plain English, approved by the user
        |   the explainer agent writes it out scene by scene, with the
        v   source of every claim
explainers/<name>/storyboard.json      authored (like a recording's trace)
        |   node explainer-author.mjs ../explainers/<name>/storyboard.json
        v
explainers/<name>/script.md            generated: what the voice says
explainers/<name>/explainer.json       generated: the shots
explainers/<name>/explainer.provenance.json   the sidecar: the flow and storyboard
        (with their hashes) each output came from, the outputs' hashes, and the
        sources behind every section
```

Never edit a generated file: change the storyboard and regenerate.
`node pipeline/explainer-author.mjs --check` (pre-commit and CI, like
`author.mjs --check`) fails when a generated file was edited by hand or is
stale, when the flow changed after generation, or when a folder has shots no
storyboard generated; `build.mjs` runs it before voicing. The storyboard
format is at the top of `pipeline/explainer-author.mjs`; the shots' format at
the top of `pipeline/explainer.mjs`. `input/example-review.flow` and
`explainers/example-review/` are a working example:

```powershell
node explainer-author.mjs ..\explainers\example-review\storyboard.json
node explainer.mjs ..\explainers\example-review\explainer.json -o ..\out\explainers\example-review.mp4
node explainer.mjs ..\explainers\example-review\explainer.json --frame 11.5 -o ..\out\explainers\still.png
```

Each shot is a diagram spec (the format above) whose elements take **`at`**
and **`out`** times in place of `step`.

- **Tone.** A storyboard section's `"tone": "setup"` or `"highlight"` reaches the
  script as `{tone=...}`, and the voice reads it with that tone's settings (see
  "Expressive voices").
- **Times** count from the shot's start: seconds, `-1` (already there, carried
  over from the shot before), a `"#marker"` in the narration, or a spoken word
  or phrase (`"register"`, `"register#2"` for its second time).
- **Shots** play their `duration`s one after another, or, with `--timing`, span
  the narration `sections` they name. They dissolve into each other
  (`transition`, 0.5 s).
- **Look.** `"look": "icons"` follows the reference product videos: a soft blue
  backdrop, each node an icon on a soft tinted disc with its label under it
  (`"size": 2` for a hero icon; a `pill` is a white chip), arrows between the
  discs, and quiet panels for groups. Titles take an accent: `"Inbox as a
  *bucket*"` draws the starred words in the brand blue. A split shot puts its
  list on the open background (optional `"logo"`, the title, then filled
  brand-blue checkboxes that fade in while each item's letters rise into place
  one after another) and the picture in a white card on its free side.
  `"look": "sketch3d"` draws every shape as a hand-drawn isometric block.
  `flat` is the default.
- **Motion.** A node's `"moves": [{ "x": 330, "y": 270, "at": "#twofa" }]` glides
  it to new centres in turn (eased; its marks go with it; arrows do not follow).
  `"overlap": true` lets a node sit on others without the layout gate failing it.
  In a manual layout an icon node's `x`, `y` is the centre of its icon (its label
  hangs below), so icons in a row line up however their labels wrap. A chip wraps
  at about twice a label's width. A badge's `"offset": [dx, dy]` moves it, e.g. beside
  an arrow.
- **Images.** A node's `"image": "brand/<file>.png"` (a logo) takes the place of
  its icon. Images are loaded before drawing; a node whose image was not loaded
  stops the render rather than drawing an empty box.
- **Split shots.** `"split": { "title": ..., "items": [{ "text": ..., "at": ... }] }`
  gives one side of the frame (42% by default) to a list: each item arrives with
  its box and a hand-drawn check (or `"mark": "cross"`). The diagram keeps the
  other side; the camera stays still. **Marks** put a check or a cross over a
  node (`"marks": [{ "on": "id", "type": "cross" }]`).
- **Offsets.** Any cue can be a little later: `"#usecases+0.3"`, `"word+1"`.
- **Diagram extras** for explainers, which stills can use too: arrow `route`s
  (`elbow` across then down, `below`/`above` for a loop round the outside), a
  node `caption` under its box, `emphasis` for a filled box, and `badges`
  on a node or an arrow. A `manual` layout is on a 1920x1080 grid, scaled to
  the size drawn.
- A cue the narration does not have stops the render before any frame, with
  the closest words. A frame whose elements have not moved is drawn once.
- **Camera.** Each shot starts wide. Arrivals within a second of each other are
  one beat. On a beat that stays on screen 2 s or more, the camera eases in to
  frame it (up to 1.5x), together with the beats of the next 4 s when they fit,
  so they land in view. On a short beat that lands outside the view it eases
  back out. A view never cuts a box, band or tag on screen in half: it grows to
  take it in, with room, or stays wide (an arrow line may run off its edge, but
  not its label, and never the shot's title). Before a
  shot ends the camera pulls back, so its last frame shows the whole picture.
  `"camera": false` turns it off for the video, a shot or one element;
  `"camera": { "maxZoom": 2 }` changes how close it comes.

**Narration.** The voice reads `explainers/<name>/script.md`, one `## section`
per part of the story:

```markdown
## csp
You give those details to [#csp] {Acmemsg|Acme Message}, a provider.

## outro {hold=3}
```

`[#name]` is a marker at the next spoken word, `{shown|spoken}` sets what the
voice says, `{hold=s}` keeps the pictures that long after the section's voice,
and `>` lines are notes. `voiceover.mjs` voices each sentence through
`tts.mjs` (cached, never billed twice), with the time of every word from the
voice when the provider gives it (ElevenLabs), else spread over the clip by
letters. It places the sentences with a 0.3 s pause between them and 0.7 s
between sections, levels each clip and the track like `narrate.mjs`, and
writes `narration.m4a` and `timing.json`. A shot's `sections` and every
`#marker` and word cue resolve against that timing:

```powershell
node voiceover.mjs ..\explainers\x\script.md -o ..\out\explainers\x\voice             # voiced
node voiceover.mjs ..\explainers\x\script.md -o ..\out\explainers\x\est --estimate    # timing only, free
node explainer.mjs ..\explainers\x\explainer.json --timing ..\out\explainers\x\voice\timing.json --audio ..\out\explainers\x\voice\narration.m4a -o ..\out\explainers\x.mp4
```

`--estimate` times the script at 2.6 words a second with no voice, for drafts.
**Gate and stills.** `--check <report.json>` judges the layout before any frame
is encoded: shapes that overlap or run off the frame, a badge on the wrong
shape, a shape on a split's panel, or a panel title wider than its panel, FAIL; an arrow label on a shape, or a shape on a band it is not in,
WARN. `--stills <dir>` writes each shot half way and at its end, and
`sheet.png` with all of them, for the visual review.

**In a video.** A manifest part `{ "explainer": "explainers/x", "intro": ...,
"outro": ... }` builds all of it with `build.mjs` (see "Build a whole video"):
voice, render, layout gate, stills, cards and `qa.mjs`. Its subtitles come from
`voice/narration.json`. `qa.mjs` warns on every picture held under the voice
longer than 2.5 s; in an explainer that is the design, so read those warnings
against the stills rather than as faults. Music is added after the user has
listened, like any video.

The **explainer agent** (`.claude/agents/explainer.md`) goes from a brief and
its sources to a storyboard for approval, then the script and shots, drafts on
estimated timing, the voice and the render, and returns the manifest part.

#### Stills inside a part

When the take could not record something live (an event that appears in
another app, a result that only arrived after the take), show a screenshot of
it instead of re-recording. List the images on the manifest part:

```jsonc
"inserts": [{
  "section": "Land Every Meeting on Your Google Calendar",   // after this card ...
  "images": [                                                // ... until the next card
    { "file": "out/<name>/stills/week.jpg", "frame": [478, 392, 146, 22], "share": 0.4 },
    { "file": "out/<name>/stills/details.jpg", "frame": [634, 118, 496, 496], "share": 0.6 }
  ]
}]
```

`build.mjs` runs `inserts.mjs` after `cards.mjs`, and the part's deliverable
becomes `final-narrated-tight-carded-inserted.mp4` (`qa.mjs` checks it and its
lineage). Each image fills the span from the end of the named card to the start
of the next card (or the outro), split by `share`, and is drawn in the app
window measured from the frame it covers: fitted, letterboxed with its own edge
colour, clipped to the window's corners, with the narration playing on. The
first image dissolves in under the card's own dissolve out, each next one
dissolves over the one before, and the last dissolves out under the next card's
dissolve in (0.4s each), so the take never shows between them. `frame` is an
optional red frame round a box in image pixels, drawn 6px outside it like the
take's own: give the inner box so the stroke never crosses what surrounds it.
`"afterS": <seconds>` on an insert lets the take play live for that long after
the card first: the images then fill the rest of the section, and the first
dissolves in over the take instead of the card (for something the take started
live but could not follow, such as a page that opens in another tab).
`"forS": <seconds>` shows the images for only that long: the last dissolves
out over the take, which plays live again up to the next card (for a still over
one line in the middle of a section). Several inserts in one part each dissolve
in and out on their own.
Placement follows the cards, so a re-render that
moves a card moves the stills too. The screenshots follow the same content
rules as a take: invented names and values, never blurred (stage them in the
page before capturing). Keep private images under `out/`, which is ignored.

### Background music

A manifest's `music` block puts a bed under the whole joined video. `build.mjs`
runs `music.mjs` right after the join, before the joined video's quality gate:

```jsonc
"music": { "style": "tech" }                     // warm | upbeat | calm | tech | playful
"music": { "style": "warm", "volume": 0.4, "seed": 2 }
"music": { "src": "brand/music/track.mp3", "credit": "Track by Artist, CC BY 4.0" }
```

- The built-in music is synthesized on this computer by a vendored audio
  engine in `pipeline/vendor/music-engine` (MIT, see its LICENSE). The same spec
  always gives the same music. `node music.mjs --styles` lists the styles, and
  `seed`, `key` and `bpm` vary or pin the piece.
- A file (`src`, any format ffmpeg reads) is levelled to the same loudness. It
  loops when it is shorter than the video; `"loop": false` plays it once. Keep
  music files under `brand/`, which is ignored, and only use music the user may
  use. Put its `credit` in the video description.
- The speech is found by measurement, so both the narration and the voiced
  cards count. The bed ducks 8 dB under it and sits `underDb` (14) below the
  voice's measured loudness, which is about 13 dB under it in the pauses.
  `volume` (0-1, 0.5 calibrated) scales it. The mix is limited and the video
  stream is copied.
- The video as it was before the mix is kept beside the output as
  `<output>.nomusic.mp4`: under the bed the pauses are no longer silent, and
  the subtitles are timed on the voice alone.
- To try music on a finished video without touching it:
  `node music.mjs --video ..\out\<name>.mp4 -o ..\out\music-trial\x.mp4 --spec '{"style":"calm"}'`.

The **music agent** (`.claude/agents/music.md`) picks a style for the video,
mixes a trial copy, measures that the voice stays clear, and asks the user to
listen before the block goes into the manifest.

### 11. Verify before calling it done

**Run the quality gate.** `qa.mjs` measures what viewers notice and the stages
only warn about, and exits 1 on any of it:

```powershell
node qa.mjs        # checks out/final-narrated-tight-carded.mp4 (or the newest stage output)
```

| Check | Fails when |
|---|---|
| `overlap` | a narration line is still speaking when the next starts — two voices at once |
| `sync` | a line's speech starts more than 250ms off its cue in `final-narrated.mp4`. A start is where a pause of 0.3s+ ends; where the clip lengths say the line before ended under 0.45s earlier, a 0.05s pause counts, and with no pause at all the line starts where the line before started plus its clip length, so lines that run together no longer fail for want of a pause |
| `deadair` | 6s+ with no narration (4s+ warns) outside the title cards |
| `frozen` | the picture barely changes for 5s+ (2.5s+ warns) — usually loading. Narration over 60% of it makes it a WARN (a hold on finished content), including a hold that runs to the end of the file |
| `black`, `streams` | black frames; audio and video of different length or offset |
| `loudness` | integrated loudness outside -19..-13 LUFS, true peak above -1 dBFS (warns) |
| `guard` | a popup check that waited its whole timeout for a popup that never showed, with 2.5s+ of it unnarrated (warns): the cause of a still, silent stretch. Move the check right after a line, shorten its timeout, or let `AUTO_SPEED` speed it up. Read from `<take>.guards.json`, which `assemble.mjs` writes beside the cues |

It writes `out/qa/qa.json` and a still per narration line and per flagged
range. A rerun replaces only those (`qa.json`, `<line|check>-NN.jpg`): anything
else in the folder, a review report or the layout report, survives it, and the
agent keeps its own reports apart anyway (`out/qa/<video>/reviews/<n>/`). The **video-qa** agent (`.claude/agents/video-qa.md`) runs it, looks at
those stills — does the screen show what the voice says, while it says it? —
and returns PASS/FAIL with the fix for each defect. Line lengths come from the
TTS cache, so it never calls the TTS API. For a video joined from several
takes, run it per part right after that part's `cards.mjs`, then on the joined
file with `--cues none --intro-s <s> --outro-s <s>`.

Then extract frames from `final.mp4` and actually look at them:

```powershell
ffmpeg -y -v error -ss 4.7 -i ..\out\final.mp4 -frames:v 1 -vf scale=860:-1 ..\out\check.png
```

Take one at each click + 0.6s and one wide per page. Confirm the zoom lands on
every click, the cursor is visible where it should be, beats are in order, and
content actually loaded — not skeletons or spinners. Iterate cuts and zooms
until clean.

## Publish a finished video

Publishing is the last step of a video, and it only happens after final
approval:
- the video's state is **done**: through the quality gate and the visual
  review (`node memory.mjs video state <name>`);
- the user has said to publish it. Only then does Claude add `--approved`.

Every published video is **HD**: `check` and `upload` probe the file with
ffprobe and refuse anything under 1920x1080, or not H.264 in yuv420p. YouTube
marks a video HD from the file itself (the API has no setting), so this is the
only place it can be ensured. A bit rate under 0.4 Mbps only warns.

Where to: `config/destinations.json` is generic, and no variable names an app.
Each destination is its own `.env` variable; leave one unset to skip it:
- `PUBLISH_DEST`: a Google Drive folder, `https://drive.google.com/drive/folders/<id>`;
- `PUBLISH_YOUTUBE_CHANNEL`: a YouTube channel, as `@handle`, its URL
  (`https://www.youtube.com/@handle`) or its `UC...` channel id.

The manifest names the video's `"title"` (the file name in Drive and the
YouTube title), its `"description"` and its Jira `"ticket"`.

What YouTube gets, built from the video itself unless the manifest's optional
`"youtube"` block says otherwise (field by field):

| Field | Default | `"youtube"` key |
|---|---|---|
| title | the manifest `title` (100 characters at most) | `title` |
| description | the intro card's subhead (an explainer part's `intro` in the manifest; else the manifest `description`); chapters from the section cards (`0:00 Intro`, then each card's start on the joined timeline; only when there are three or more, each 10s or longer); the outro card's contact line | `description` (replaces all three: chapters and the contact line too, so leave it out to keep them) |
| tags | the section card headlines | `tags` |
| thumbnail | `PUBLISH_YOUTUBE_THUMBNAIL` (a path with `<name>` for the video name, for a designed thumbnail) when that file exists, else the first part's intro title card (`cards/intro.png`); over 2 MB it is sent as a 1280-wide JPEG | `thumbnail` (repo-relative) |
| privacy | `PUBLISH_YOUTUBE_PRIVACY`, else `public` | `privacy` |
| language | `PUBLISH_YOUTUBE_LANGUAGE`, else `en` (title and audio) | `language` |
| category | `28`, Science & Technology | `categoryId` |
| AI disclosure | yes when a part has an avatar card (a realistic AI presenter) | `syntheticMedia` |
| recording date | the build time | |
| always | not made for kids, embeddable, public stats, standard YouTube licence | |

An explainer has no section cards, so it gets no chapters by itself: write
them in the manifest's `youtube.description` from its narration timing (each
section's start in `voice/timing.json`, plus the intro card's length less the
0.75 s dissolve), merging any chapter shorter than 10 s into its neighbour.

`check` prints all of it, so it can be read before approval.

Uploads run as you, with the Drive API and the YouTube Data API (no service
account: those cannot upload into a personal Drive or to a channel). One-time
setup:
1. In Google Cloud, enable the Google Drive API and the YouTube Data API v3, and
   create an OAuth client ID of type **Desktop app**. Put its id and secret in
   `.env` as `GOOGLE_OAUTH_CLIENT_ID` and `GOOGLE_OAUTH_CLIENT_SECRET`.
2. Run `node publish.mjs auth` and sign in in the browser. It writes
   `GOOGLE_OAUTH_REFRESH_TOKEN` (Drive) into `.env` and never prints it.
3. For YouTube, run `node publish.mjs auth youtube`, sign in with an account
   that manages the channel and pick the channel (often a brand account) when
   Google asks. It writes `YOUTUBE_OAUTH_REFRESH_TOKEN` and prints the channel
   the token uploads to.

Before every YouTube upload, `publish.mjs` asks YouTube which channel the token
signs in as and refuses unless it is the configured one, so a video never lands
on the wrong channel. `check` shows that channel too. A Google Cloud project
that has not passed the YouTube API audit can only upload private videos:
`upload` says so when YouTube changed the privacy, and the video is then made
public in YouTube Studio. Custom thumbnails need a verified channel
(youtube.com/verify); when YouTube refuses one, the upload still stands and
`node publish.mjs thumbnail <name> --approved` sets it later.

The YouTube sign-in can only act as a channel whose **brand account** the
signed-in Google account manages; a role given in Studio → Settings →
Permissions works in Studio but never for the API, and the token then signs in
as a personal channel, which the channel check refuses. Until a brand-account
manager or the owner signs in once, the video is uploaded in Studio by hand,
with what `check` prints.

**Subtitles.** `node publish.mjs subtitles <name>` writes `out/<name>.srt`
(English, with timing) from what the video says: the intro card's voice, every
narration line, each section card's headline and the outro card's voice. Each
line is placed from the edit (its cue through tighten's time map, after the
intro card and the section cards) and then snapped to where the speech starts
in the final audio (the voice-only `<name>.nomusic.mp4` when music was mixed
in, since a music bed fills the pauses), so it matches what is heard; it ends
where that speech stops. An explainer line is placed on its first spoken word
instead, from the voiceover's word times. In a joined video each part's
lines are placed on its own clock and moved to where the join put it
(`build.json`); an intro or outro card counts only when the part declares one,
not because a card file was left from an earlier build. Where two parts'
subtitles overlap at a join, the first ends as the next begins. Lines longer than two subtitle rows
(84 characters) are split at sentences, or evenly at a comma; with word times
each piece starts on its own first word, otherwise the line's time is shared
out by text length. Upload it in Studio under Video elements →
Subtitles → Upload file → With timing.

**YouTube kit.** `node publish.mjs youtube <name>` writes `out/<name>/youtube/`:
everything YouTube Studio asks for, in one folder, for an upload by hand (a
channel the API cannot reach) or a look before an API upload. `upload` writes
it too, after every publish. It holds the video (`<name>.mp4`), the thumbnail
(under YouTube's 2 MB), the timed English subtitles (`<name>.en.srt`),
`title.txt`, `description.txt` (the lead, the chapters, the contact line),
`tags.txt` (comma-separated, as Studio takes them), `problems.txt` (Studio's
Problems field: `m:ss question` lines from the manifest's `youtube.problems`,
one question per section card), `metadata.json` (every field at once) and
`README.md`, the Studio checklist: which file goes where and every setting
(category, language, audience, altered content, recording date, visibility).
A manifest's own `youtube.description` is the lead: the chapters and the
contact line still follow it, unless it already has chapter lines. A title
card shorter than 10s is folded into the first chapter, which starts at 0:00,
since YouTube drops every chapter when one is under 10s.

```bash
cd pipeline
node publish.mjs check acme-tour                # what would be published, and what blocks it
node publish.mjs upload acme-tour --approved    # upload to every destination
node publish.mjs upload acme-tour --approved --replace-youtube   # also a new YouTube video
node publish.mjs thumbnail acme-tour --approved # set the thumbnail on the video already on YouTube
node publish.mjs subtitles acme-tour             # write out/acme-tour.srt (timed English subtitles)
node publish.mjs youtube acme-tour               # write out/acme-tour/youtube/ (the YouTube kit)
node publish.mjs jira acme-tour --ticket ACME-123 --comment <id>   # after Claude posts the link(s)
npm run publish-video -- check acme-tour        # the same, via npm
```

After an upload:
- the video's state is **published**, with the links, the Drive file id, the
  YouTube video id and the destinations;
- its page shows it, and the shared memory store has its publication record
  (`video sync`): the destination, the links and the date.

Claude then posts the links on the ticket through the Atlassian MCP tool and
records the comment with `publish.mjs jira`. Publishing again uploads a new
revision of the same Drive file, so the Drive link stays the same. YouTube
cannot replace a video's file, so a video already on the channel is skipped
unless `--replace-youtube` is given; that uploads a new video and leaves the
old one for you to unlist or delete in YouTube Studio. If one destination
fails, the others are still recorded; rerun `upload --approved` after the fix.
A new build or review moves the status back until the video is published
again.

## Project memory


`memory/` holds what the project knows:
- `rules.md`: standing rules. `CLAUDE.md` imports it (`@memory/rules.md`), so
  Claude Code loads it in every session.
- `pipeline-lessons.md`: how the pipeline behaves in practice, and the trace
  changes that fixed each problem.
- `features/<app>/`: one folder per application.
  - `data/features.json` is the app's **feature catalog**, the initial feature
    set: one document per feature, with category, description and source. Its
    `generated` date says what it covers.
  - The `.md` pages next to it are **video pages**, one per filmed feature,
    naming the videos that cover it.

Each app can have an online source. `config/sources.json` is generic: it names
no app or location, only how to recognise and read each kind of source (a
Google Drive folder, for now). The location comes from `.env` as
`FEATURE_SOURCE`, and the app it feeds as `FEATURE_SOURCE_APP` (no variable is
named after an app), for example `FEATURE_SOURCE=<Drive folder URL>` and
`FEATURE_SOURCE_APP=acme` for `memory/features/acme/`.

Those sources are reachable only as Claude tools (MCP), so a Claude Code agent
does the sync, `.claude/agents/memory.md`:

1. **At session start**, a SessionStart hook (`.claude/settings.json`) runs
   `node pipeline/memory.mjs hook`. When a source hasn't been synced within
   `MEMORY_MAX_AGE_H` hours (default 24), it asks Claude to launch the memory
   agent.
2. **The agent finds the deltas.** It lists the source, then
   `memory.mjs diff` compares the listing with the app's `data/sources.lock.json`.
   Files from on or before the catalog's `generated` date count as covered;
   `memory.mjs baseline` records them without reading them.
3. **It merges what changed.** It reads only the new or changed files and
   writes the features they describe into the catalog with `memory.mjs upsert`.
   A feature is matched by name; a new one gets the next `feature-NNN` id.
4. **It records each file** with `memory.mjs mark`.
5. **It indexes them** into the shared memory store with `memory.mjs index`.
6. **`build.mjs` warns too,** at the start of a build, when a source is stale.

The searchable, shared memory is Weaviate Cloud (see "Shared memory store"
below).

**Sessions are attributed to a person** at session start: the hook names
`MEMORY_USER` (default: `git config user.email`) and the session id. The
person is not written to the store.

**Every session leaves what is worth keeping.** A SessionEnd hook
(`node pipeline/memory.mjs session end`) starts the extraction in the
background (see "What a session leaves behind" below). It keeps the session's
facts, a handoff, proposed lessons, and a summary built from the record, not by
a model: the prompts, files changed, commits and pull requests, and where it
ended. `session end --dry-run --transcript <jsonl>` shows that summary. The
transcript itself stays where Claude Code keeps it.

**Every new video is a new session.** Before starting work on a new video (a
new flow, trace or manifest), Claude runs
`node pipeline/memory.mjs session video <name> --session <id>`. The store hears
which video the session works on, and the video's brief is shown.

**Earlier sessions can be backfilled.** `memory.mjs backfill` queues every
earlier transcript of this project that Claude Code still keeps (the current
session excepted) for extraction, which the following session starts then run a
few at a time (Claude Code usage: about one session's worth each).

**Private apps stay out of the repo.** An app's target, flows, traces,
scripts, manifests, catalog and brand files can be kept out of the repo by
listing them in `.git/info/exclude`, which is local and never committed, so the
public `.gitignore` names no private app. They stay on disk for local builds. The sync record
(`data/sources.lock.json`) sits next to each catalog, so it's private with it.
`node docs/check.mjs` fails if a committed trace, script or manifest uses a
gitignored target. It also fails if `.env` and `.env.example` list different
keys.

```bash
cd pipeline
node memory.mjs status                       # apps, catalogs, sources, last sync, store configured?
node memory.mjs source acme                # the source's kind, id, and the tools to list/read it
node memory.mjs diff acme list.json        # remote listing vs the lock
node memory.mjs baseline acme list.json
node memory.mjs upsert acme found.json --source "Surveys Rollout One-Pager.pdf"
node memory.mjs mark acme <fileId> --title "<t>" --modified <iso> --kind feature --features feature-262
node memory.mjs synced acme
node memory.mjs session video acme-tour --session <id>   # this session now works on acme-tour
node memory.mjs session end --dry-run --transcript <jsonl>   # the summary a session leaves
node memory.mjs backfill --dry-run           # earlier sessions not yet extracted
node memory.mjs index --dry-run              # what the shared store would be sent
node memory.mjs index                        # every file, sidecar and video state -> the store
node memory.mjs store status                 # where the store is, records by type
node memory.mjs recall "do red frames cross the text" --app acme   # search the store
node memory.mjs extract --session <id> --dry-run   # what a session's extraction would send, and how
node memory.mjs brief --video acme-tour     # a video's state, last handoff and facts
node memory.mjs lessons list                 # proposed lessons, and ones to revise or promote
node memory.mjs lessons approve 3fa2c1 --public --section Explainers
node memory.mjs lessons publish --dry-run    # what memory/pipeline-lessons.md would become
node memory.mjs improvements list            # proposed and approved pipeline changes
npm run memory -- status                     # the same, via npm
```

### Shared memory store

The pipeline's memory is Weaviate Cloud, one store shared by everyone who works
on the pipeline. The repo's files stay the source of truth: the store indexes
them so anyone can ask about them, and will add what files never held (session
facts, lessons, run history).

- **One collection of typed records.** Weaviate's Free plan allows one
  collection, so every record sits in `Memory` with a `type` (`file`, `video`,
  `build`, `review`, `publication`, and later `fact`, `lesson`, `run` and
  others). A record is keyed by its type and key, so writing it again replaces
  it. Only types meant for semantic search carry `text`, the one field that is
  embedded (Weaviate Embeddings), so the rest spend no embedding requests. A
  `video` record carries one line about the video (its title, status, last
  build, review and publication), embedded again only when one of those
  changes; `file`, `build`, `review`, `publication`, `session`, `run` and
  `step` records carry none, being looked up by exact fields (their words are
  searchable elsewhere: file contents as chunks, failures as evidence, sessions
  as facts).
- **`memory.mjs index`** walks `input/`, `scenarios/`, `scripts/`,
  `explainers/`, `videos/`, `memory/` and each video's folder in `out/` (not
  caches such as `out/tts/`). Each file is recorded with its kind (flow, trace,
  script, selectors, storyboard, manifest, video state, narration, timing,
  qa, ...), its video, its app, whether git ignores it (`private`), a hash
  (size and time for files over 8 MB) and what it was generated from: a
  generated script from its trace, an explainer's files from its storyboard and
  flow, a build's files from its manifest. Each video's state becomes a `video`
  record and its last build, review and publication. Only what changed is
  written; files that are gone are removed.
- **`memory.mjs video sync`** (run by `build.mjs` after every build) mirrors that
  video's state to the store.
- **Search: `memory.mjs recall "<question>"`.** `index`
  also cuts the readable files into `chunk` records of about 300 tokens, one
  idea each, titled by their heading path: feature pages, app rules, project
  memory (rules and the other `memory/*.md` pages), flows, explainer narration
  as it is heard (markers and spoken forms removed), each catalog feature, and
  each manifest's title and description. A chunk changes with its file and goes
  when its file goes. `memory/pipeline-lessons.md` is not chunked: it is
  generated from the `lesson` records, which recall already finds, so each
  lesson shows up once. A hit without a title (a lesson, fact or improvement)
  is shown by its first words, its kind and status, and its key. On Weaviate, recall is a hybrid search (keywords and meaning together,
  over title and text); the file stand-in ranks by keywords (BM25). `--app`,
  `--video` and `--type` (chunk, fact, video, lesson, evidence, improvement)
  narrow it first; `--json` for tools. Search by meaning answers "about what";
  for an exact state ("which videos are not published yet") use `brief` or
  `video state`, which filter on the status itself. About 500 chunks cover this repo today, well within
  the Free plan's 2,000 embedding requests a day; only changed chunks are sent
  again.
- **Without a cluster**, `WEAVIATE_URL=file:<path>` keeps the same records in a
  JSON file: the tests use it, and so can a dry look at what would be sent.

**What a session leaves behind.** When a Claude Code session ends, the
SessionEnd hook starts `memory.mjs extract` in the background, so it outlives the
session. Claude reads the session's turns, masked (no tool output, emails and phone
numbers hidden), with the facts already known, and returns, checked against a
schema:
- **facts:** decisions with their reason, findings and the person's preferences,
  one self-contained statement each. A fact said again is the same record; one
  Claude says replaces an older fact marks that one superseded.
- **a handoff** per video: what was being done, the next step, open questions.
  The next one for the same video replaces it.
- **proposed lessons and improvements,** each with the evidence from the
  session. Nothing proposed is applied: they wait for a person's approval.

All of it is stored as private records (a conversation can mention any app).
Raw turns are not copied to the store: the Free plan's 100,000 objects would
not hold them for long, and what a later session needs is what was extracted.
The transcript stays on the machine where Claude Code keeps it.

How Claude is reached depends on where the pipeline runs (`MEMORY_EXTRACT_VIA`):
- **`claude-code`** runs a one-off `claude -p` under the machine's Claude Code
  login: no key, the person's own plan. It loads no project settings (so no
  hooks: an extraction never starts another), saves no session, uses no tools,
  runs outside the repo and never sees `ANTHROPIC_API_KEY`, which would switch it
  to that key's billing. Not `--bare`: that mode only takes an API key.
- **`api`** uses the Anthropic API (official SDK) with `ANTHROPIC_API_KEY`, for
  a server or CI: Claude Opus 5.5 by default, JSON-schema output, server-side
  fallbacks on a declined request.
- **`auto`** (the default) picks `api` when a key is set, else `claude-code`
  when `claude` is installed.

An extraction that never finished (laptop closed, offline) is restarted by the
next session's start, at most hourly. Several waiting sessions run one after
another in one background process (`extract --sessions <id,id>`), never side by
side. `memory.mjs extract --session <id>
--dry-run` shows what would be sent and how; `--print-prompt` prints it.

**What a session starts with.** The SessionStart hook adds a brief to the
context: the open videos, the last handoffs, and how many lessons and
improvements await review. `memory.mjs session video <name>` (and `memory.mjs
brief --video <name>`) shows that video's state, its last handoff and its
current facts.

**How the pipeline learns.** Lessons and improvements come from what actually
happened, are approved by a person, and are kept only while they keep working.

1. **Evidence is recorded automatically** (`evidence` records): a build that
   failed or failed the quality gate, a failed visual review, a build accepted
   with open findings (from each video's state, on `video sync` and `index`),
   and a build step that failed or was cut off (from the run journal, on `run
   sync`). The extraction sees the latest evidence.
2. **Claude proposes** at session end: lessons (what to do differently, with the
   evidence) and improvements (a change to the code or design, what it touches
   and what it prevents).
3. **A person decides.** `memory.mjs lessons list` shows what waits;
   `lessons approve <key> [--public] [--section <s>] [--text <t>]`, `reject`,
   `revise <key> --text <t>`, `retire`, `promote`. An approved lesson is
   private unless `--public`; only public lessons go into the repo file. An
   approved improvement is made on its own branch and PR, then marked `improvements
   done <key> --pr <url>`.
4. **Every later session reports outcomes:** for each published lesson it put to
   the test, whether the lesson held or broke. A break is also evidence. Only a
   session that began after the lesson was published can test it: a backfilled
   or archived session is where lessons came from, and judging them by it would
   count their origin as a break.
5. **The record decides what is proposed next.** Five holds and no break: ready to
   become a standing rule (`lessons promote` prints it for `memory/rules.md`).
   Two breaks: needs revising, since a lesson that is ignored needs a check in
   code, not a reminder. The brief at session start says how many of each.

**`memory/pipeline-lessons.md` is generated from the store** (`memory.mjs lessons
publish`, then the usual branch and PR). The title, the introductions and the
section headings stay as people wrote them; the bullets are the published,
public lessons, in their sections, new ones at the end of theirs (a section the
file lacks is added at the end). A bullet added or edited by hand is imported
first, matched by its section and bold title, so editing the file still works.
A revised, retired or private lesson leaves the file. The first publish of the
current file changes nothing but a few stray blank lines between bullets.

| Variable | Default | What it does |
|---|---|---|
| `MEMORY_LESSONS_FILE` | `memory/pipeline-lessons.md` | the lessons file `lessons publish` writes; the tests use a copy |
| `MEMORY_EXTRACT_VIA` | `auto` | how Claude is reached for extraction: `auto`, `claude-code` or `api` |
| `MEMORY_EXTRACT_MODEL` | Claude Code's own model; `claude-opus-5-5` on the API | the model that extracts |
| `ANTHROPIC_API_KEY` | none | the key for `api` mode; never passed to `claude -p` |
| `MEMORY_CLAUDE_BIN` | `claude` | the Claude Code command; the tests point it at a stand-in |
| `MEMORY_STORE_STATE` | `memory/.store-state.json` | this machine's record of ended and extracted sessions (gitignored; the log is `memory/.extract.log`); the tests move it |
| `MEMORY_EXTRACTING` | unset | set to `1` inside an extraction's own processes, so the hooks stand down there |
| `WEAVIATE_URL` | none | `https://<cluster>` (Weaviate Cloud), `http://localhost:8080` (a local Weaviate), or `file:<path>` (a file standing in for it) |
| `WEAVIATE_API_KEY` | none | the cluster's API key (the Admin key, per Weaviate's client docs) |
| `WEAVIATE_GRPC_PORT` | `50051` | a local Weaviate's gRPC port |
| `WEAVIATE_VECTORIZER` | `weaviate` on Weaviate Cloud, `none` locally | how `text` is embedded: Weaviate Embeddings, or not at all |
| `WEAVIATE_COLLECTION` | `Memory` | the collection; the tests use one of their own and delete it |

`node docs/check.mjs` fails if a `videos/*.json` isn't named on a video page.

## Documentation as code

The docs change in the same commit as the code they describe, and three things
enforce it — all running one script, `docs/check.mjs`:

```powershell
node docs/check.mjs         # regenerate the diagrams, check coverage
node docs/check.mjs --ci    # also fail if regenerating changed a committed file
```

**What it guarantees**

- **Generated docs cannot drift.** `docs/*.puml`, `docs/C4.md` and
  `docs/ProductVideo-C4.mdj` are rendered from `docs/c4-model.mjs` and
  `docs/persistence-model.mjs` (both deterministic), so they are regenerated,
  never edited.
- **Prose cannot silently fall behind.** What must be documented is derived from
  the code itself, and the check fails with the exact list of what is missing:

  | From the code | Must appear in |
  |---|---|
  | every `pipeline/*.mjs` file | `docs/c4-model.mjs` and `README.md` |
  | every `process.env.NAME` a stage reads (OS variables excepted) | `README.md` |
  | every script in `pipeline/package.json` | `README.md`, as `npm run <name>` |
  | every option `target.mjs` accepts | `README.md`, as `"key"` or `` `key` `` |
  | every command `script.mjs` parses | `README.md` or `scripts/grammar-tour.demo` |

  It catches what is *missing*, not what is *wrong*: when a change alters what
  a stage does, its description in the model and the README still has to be
  updated by whoever made the change.
- **Every level of the architecture is drawn.** Mentioning a stage somewhere
  in the model is not enough. The model's own validation (run by every
  regeneration, so by the check too) fails on a gap:

  | Rule | Fails when |
  |---|---|
  | every container has an L3 diagram | a container on L2 has no `Container_Boundary` diagram of its own |
  | every outside party is on L1 | a person or external system drawn on any diagram is missing from L1 context |
  | every pipeline file is in an L3 | a `pipeline/*.mjs` file is named by no L3 diagram title or component |
  | every dependency is drawn | a `dependencies` entry in `pipeline/package.json` is named by no element, so a new client library (an outside service) cannot arrive undrawn |

  These were added after `memory.mjs` and its first cloud store reached `main`
  drawn on L2 only: the earlier rules passed because the model mentioned both once.

**Where it runs**

| When | How | Effect |
|---|---|---|
| Claude Code edits a file in `pipeline/`, the model or the README | PostToolUse hook in `.claude/settings.json` | regenerates the diagrams and tells Claude what the docs now miss, so it fixes them in the same change |
| every commit | `.githooks/pre-commit` — enable once per clone: `git config core.hooksPath .githooks` | regenerates and stages the diagrams; blocks the commit on a coverage gap, a script out of step with its trace, or a private value in the lines it adds (`docs/private-scan.mjs`, below) |
| every PR (into any branch, so a stacked PR is checked too) and push to `main` | `.github/workflows/docs.yml` | fails if the diagrams were not regenerated or coverage has a gap |

`CLAUDE.md` states the same rule for any Claude session.

**Nothing private is committed.** The repo is public, so the pre-commit hook
scans every line a commit adds (`node docs/private-scan.mjs`). Its terms come
from what this machine knows is private: the gitignored targets (their names,
the hosts they open, the real values their `replaceText` swaps out), the
gitignored apps, videos and explainers, the id-like values in `.env` (keys,
tokens, voice and channel ids, locations) and your own email. It also flags any
email outside example and no-reply domains and any real-looking phone number
(the reserved 555-01xx ones pass). Hits are shown masked, never in full. CI has
none of the private files, so this check lives only in the hook.

## Tests

Node's built-in runner (`node:test`), so there is nothing extra to install.
From `pipeline/`:

```powershell
npm run test               # everything
npm run test:unit          # pure functions, no ffmpeg, no network (well under a second)
npm run test:integration   # the real CLIs end to end; needs ffmpeg (about a minute)
```

| Suite | Folder | Covers |
|---|---|---|
| unit | `pipeline/test/unit/` | voice choice and the avatar switch (`tts.mjs`, `fetch` stubbed); the script language (`script.mjs`); trace authoring and narration budgeting (`author.mjs`); brand colour helpers (`brand.mjs`); stills timing, card holds and window detection (`inserts.mjs`); cut seams, patch timing, the frame comparison and the patch spec check (`frames.mjs`); capture size (`paths.mjs`); target text patterns and styles (`target.mjs`); the music spec, speech spans, bed gain and the vendored engine's determinism (`music.mjs`); diagram specs, flow ranks, label-sized layout, arrow ends, icons and step rendering, routes, badges and partial paths (`diagram.mjs`); explainer specs, shot spans, cues on seconds, markers and words, progress and frame keys (`explainer.mjs`); the layout gate (`explainer.mjs`); hand-drawn strokes, blocks, node images, split panels, marks and cue offsets (`sketch.mjs`, `diagram.mjs`, `explainer.mjs`); the icons look (accent titles, discs, chips, level arrows, a panel title that fits), moving nodes and the overlap exemption; what a storyboard generates and refuses (`explainer-author.mjs`); the script language, character times to words, the narration timeline, estimates and subtitle cues (`voiceover.mjs`), the timed ElevenLabs call (`tts.mjs`, `fetch` stubbed); the shared memory store's record ids and rules, its file stand-in, what each path is indexed as, lineage, video state records and syncing only what changed (`store.mjs`, `memory-index.mjs`); the run journal's signatures, changed files, lock and stale lock, input chain, skip rules and store records (`runlog.mjs`); chunking by heading and paragraph, catalog, manifest and narration chunks, keyword ranking, search within types and filters, chunks kept in step with their files (`memory-index.mjs`, `store.mjs`); the extraction prompt (masked, bounded), how Claude is reached where the pipeline runs, the strict schema, and what an answer becomes in the store (`extract.mjs`); the lessons file round trip (the committed file too), stable keys, new lessons in their section, evidence from video states and run journals, and when a lesson is ready to promote or needs revising (`lessons.mjs`); the guards: real values in a script line or selectors file (comments skipped, whole pairs only as quoted strings), sections that talk before their page has loaded, the private-name scan of a staged diff, and ffmpeg required under CI; pauses against measured line lengths, popup guards after a part's first line, typing speed in the script and trace, card voice gains, waiting for free memory, and the preflight verdict (signed in, a sign-on bounce, another site, a regional host, a first screen that never appears); popup checks that would wait in silence, in a script and in a take, and the account checks (well formed, and which warn); time maps both ways (through a sped-up stretch, a card, a chain of maps back to the capture clock) and where a line starts when it runs into the one before |
| integration | `pipeline/test/integration/` | `author.mjs` -> `script.mjs` -> loading the scenario, in a temp folder; `author.mjs --check` on the committed traces; `cards.mjs` with the avatar on, off, with a clip missing and with a bad `DEMO_AVATAR`, checking durations, audio and pixels in the rendered cards; `music.mjs` on generated audio (the bed in the pauses, ducked under the voice, the video copied, the voice-only copy kept, a looping file, refusals); `diagram.mjs` from the command line (a PNG per step, sizes, the example spec, icon search); `inserts.mjs` on a generated carded video (a diagram full-frame with no take between card and steps, a screenshot in the app window, two inserts in one part with `forS` handing back to the take); `explainer.mjs` from the command line (size, length and frame count, building up over time, the same twice, narration timing, stills, the example, refusing a missing cue); `voiceover.mjs` from a seeded clip cache (track length and loudness, speech where the timing says, markers, holds, `--estimate`, `narration.json`) and `explainer.mjs --audio` laying it under the pictures; `explainer.mjs --check` (PASS, WARN and a FAIL that stops before encoding) and `--stills`; `explainer-author.mjs` in a temp folder (generate, then `--check` catching a hand edit, a changed flow and a missing sidecar; the committed example) and the generated sketch3d shots drawn into a frame (panel, ticks, a cross, an image); an icons-look split still (backdrop, logo, filled checkboxes, a cross box, the white card) and the same still twice; `publish.mjs` subtitles for a built explainer of generated media under a music bed (each line and each piece of a long one on its spoken words, the intro found on the voice-only track; a joined video's second part placed where the join put it, a leftover intro card not counted); `voice-design.mjs` against a local stand-in for the ElevenLabs API (previews, create, a refusal) and `voiceover.mjs` with delivery settings and per-step tones from a seeded cache; `memory.mjs index` and `store status` on this repo into the file stand-in (kinds, videos, lineage of the committed examples; a second run and a dry run write nothing), `memory.mjs recall` finding the rule asked about and narrowed by type and app, and the store (records and search) against a real Weaviate (a container in CI, skipped where `WEAVIATE_TEST_URL` is unset); resumable runs with real processes (a build killed mid-step, a second build refused meanwhile, `--resume` skipping what finished, a hand-edited file running its step again) and `memory.mjs run sync` into the file stand-in; session extraction through a stand-in `claude` that checks how it is called and a local stand-in for the Anthropic API that checks the request (schema, fallbacks), superseding, the brief, the SessionEnd hook extracting in the background, and the hooks standing down inside an extraction; the self-learning loop from the command line on a copy of the lessons file (import, a proposed lesson approved into its section, held and broken outcomes reaching the list and the brief, revise, promote, retire, an improvement approved and done); the guards from the command line (the driver refusing a script that names a real value before Chrome starts, with the value masked; `build.mjs` refusing a script out of step with its trace, in a throwaway copy of the pipeline; a `qa.mjs` rerun leaving a review report beside its stills; the private-name scan on a throwaway git repo; a build stopping at a part whose preflight fails, before anything records, and `--no-record` skipping it; the warning about a later part closing a popup after its first line, before the parts run; `author.mjs --check` warning about a line longer than the pause after it, from a seeded clip cache, and about the example's silent consent check; `qa.mjs` naming a popup check that waited its whole timeout in silence, and not one that fired; a malformed account check stopping a build and a good one reaching the preflight; `assemble.mjs` fast-forwarding a silent popup check and writing it to `guards.json`, keeping the picture on the overlays' clock after a cut at the start (pixels either side of a click), keeping a sped-up click's red frame up 600ms and leaving out the frames `HIGHLIGHT_SKIP_MS` names, resuming a cut on the newest frame inside it rather than the one before it, and painting `FRAME_PATCHES` only on frames whose box matches the reference; `qa.mjs` passing lines that follow a short pause or none and still failing a late one; `tighten.mjs` keeping its seams off typing, `cards.mjs` writing its time map and the seams on its clock, and `timemap.mjs` mapping a carded time back to the capture clock or naming the intro card); a full build out of tree (`build.mjs --out`: every stage after recording on a synthetic take, the join, the music bed and the joined qa, from a seeded clip cache, with nothing written to the repo's `out/` or `memory/`); the driver's in-page code in a headless Chrome (which box a red frame draws round: a list row, a bordered field, a role=option, a button or bare text as they are, a container too wide or tall; and the repaint changing the page on every nudge, which is checked instead of the screencast because a headless Chrome sends screencast frames on repaint or not depending on the launch); `cards.mjs` levelling card voices seeded at levels 14 dB apart to -16 LUFS |

Neither suite calls a text-to-speech API, a browser or the app: the avatar
clips and the take are solid-colour stand-ins made with ffmpeg, and the voice
and avatar variables are cleared for every run, so a developer's `.env` cannot
change a result. Fixtures are the committed example trace and generated files
only, never a private app's. The integration suite skips itself where ffmpeg is
missing locally; under CI (`CI` set, as on GitHub Actions) a missing ffmpeg
fails the run instead, so a green check never means the tests were skipped. The
browser tests do the same with Chrome (`CHROME_PATH`, or where the driver looks):
GitHub's Ubuntu runners have it.

`.github/workflows/tests.yml` runs both suites, as separate jobs, on every pull
request, every push to `main` and every merge-queue group.

## Differences from the gist

The gist targets macOS and one specific app. Changes made:

- **`compose.mjs` replaces Recordly** — the gist's step 7 shelled out to
  `Recordly.app`, which has no Windows build, so the pipeline could not finish
  here. The replacement reads the same project and telemetry files and renders
  zoom/pan, cursor and window frame directly.
- **`focusTrack` on zoom regions** — the gist collapsed a merged region to the
  *last* click's focus, which frames the final click and leaves every earlier
  click in the cluster off screen. Regions now carry every click position and
  the compositor pans across them. `focus` is still written for compatibility.
- **Chrome discovery** — was a hardcoded macOS path; now `CHROME_PATH` else the
  standard Windows / macOS / Linux locations, with Edge as a last resort.
- **`--use-mock-keychain`** — macOS-only cookie-decryption workaround, now
  applied only on darwin. Windows encrypts cookies with DPAPI, where the flag is
  meaningless.
- **`--force-device-scale-factor=1`** — added. Windows display scaling (125% /
  150% is the norm) otherwise makes `innerWidth` and the screencast size
  disagree, so frames come out the wrong size.
- **Tab matching** — the gist hardcoded `localhost:5175` / `auth0.com`; scenarios
  now declare `PAGE_URL_MATCH`, defaulting to the host of `APP`.
- **Pre-take logout is optional** — the gist required auth selectors on every
  scenario. Now it runs only when `userMenu` + `logoutItem` + `loginHeading` are
  present, so no-auth flows work.
- **Process teardown** — `chrome.kill()` only reaps the launcher process on
  Windows; the driver uses `taskkill /T /F` on the tree instead.
- **ffmpeg concat paths** — the concat demuxer treats `\` as an escape inside
  quotes, so frame paths are normalised to forward slashes. Without this every
  Windows run fails to find its frames.
- **ffmpeg override + error** — honours `FFMPEG`, and a missing binary reports
  the install command instead of a bare `ENOENT`.
- **Guards** — empty telemetry, over-aggressive cuts, and malformed scenario
  exports now fail with a message that says what to fix.
- **Targets** — the gist hardcoded the app URL in the scenario and had no way to
  sign in; a signed-out profile just made the take fail. Targets add the app URL,
  credentials (`env:` references, `.local.json`, `.env` or `DEMO_*`), and an
  `auth.start` that puts the app in the right state before rolling.
- **Scripts** — a plain-text flow format that compiles to a scenario, so a demo
  can be written and reviewed without touching JavaScript.
- **Capture gating** — the gist started the screencast on every navigation,
  including the pre-take logout, which put off-camera steps at the head of the
  video. Capture is now gated on the take actually having started.
- **`d.type` / `d.key` / `d.open` / `d.appears`** — added. Typing logs a
  telemetry sample per keystroke, so the composited cursor stays on the field
  instead of drifting toward the next beat.

Unchanged: the frame timing model, the cut/shift maths, the original input
primitives, the selector grammar, and the zoom-region clustering.

## Gotchas

| Symptom | Cause / fix |
|---------|-------------|
| `ffmpeg not found` | A shell opened before the winget install still has the old PATH. Reopen it, or set `FFMPEG` |
| `--dry-run` did nothing and the stage rendered for real | `npm run <stage> -- --dry-run` in PowerShell: the shell eats the bare `--` before npm sees it, so the flag never reaches the script and there is no error. Quote it — `npm run tighten '--' --dry-run` — or call `node tighten.mjs --dry-run` directly |
| `no project at ...` | `compose.mjs` ran before `project.mjs` |
| `video not found` | The project moved between machines. `compose.mjs` also tries a sibling of the project file; otherwise fix `videoPath` |
| Compose is slow | Expected: ~4-5x the video's length at 1080p60 (~14 frames/sec). `X264_PRESET=veryfast` trades a little size for speed. Run it in the background for anything over ~2 minutes |
| Cursor missing at a click | The click is outside the zoomed view — the region's focus is elsewhere. Check the `focusTrack` that `project.mjs` printed |
| Frames are the wrong size / blurry | Display scaling. The driver pins `--force-device-scale-factor=1`; if you removed it, put it back |
| `viewport is 1425x795, wanted 1440x810` warning | Window-fit loop lost to a min-size or snap constraint. Framing shifts but telemetry stays correct |
| `app page not found` | The flow leaves the `APP` origin. Add the other host to `PAGE_URL_MATCH` |
| `race: nothing appeared` after an auth click | A page you did not anticipate (account chooser, consent variant). Look at the last jpg in `out/frames/` to see what was on screen |
| `btn:` spec times out | Text is not exact. `btn:` matches exact trimmed textContent, aria-label, or inner `img[alt]` — avatar buttons flip between initials text and an alt-named image, so give both: `btn:Jane Doe\|JD` |
| Video freezes mid-flow | Dead air. Step 9 removes it automatically once narration exists; for a wait you have to shorten earlier, see step 5 |
| A narration line fades in or out mid-word | A seam landed on speech. `tighten.mjs` now refuses to write when that happens — if you see it in an older render, re-run the stage |
| One line sounds quieter than the rest | The provider returned that clip low — short lines are the usual offenders. `narrate.mjs` levels every clip before the mix and prints what it moved; check its `levels:` line. If it is still uneven, the clip needed more than the ±6 dB cap, so reword or re-render it |
| A long silence `tighten.mjs` will not remove | It is silent but not frozen — an answer streaming in, or a question being typed. That is invisible to the stage by design. Add a `say` over it (step 8); do not lower `--min` |
| The video got *longer* after adding narration | Expected. A stretch that was being played at `--speed` because it was frozen and silent is no longer silent, so it plays at 1x. Narrated content at normal speed beats sped-up silence, but check the runtime is still what you want |
| A zoom snaps instead of easing | A seam landed on the zoom ramp. Same fix; the placement check covers zooms too |
| The demo jumps from "Found tools" to a finished answer | A `CUTS_MS` range spans the answer being written. Use `SPEEDS_MS` for that span instead — see step 5 |
| Video ends on a frozen frame with nothing happening | The take kept rolling after the last line. `tighten.mjs` trims that tail to `--tail`; if it survived, the tail was not silent — check for a narration clip still playing under it |
| `tighten.mjs` made the answers unreadable | `--min` is too low, so the reading pauses between spoken lines got compressed along with the real waiting. Raise it and re-check `--dry-run` |
| Tightening feels abrupt / jumpy | Not `--min` — that decides *what* gets compressed, not how hard. Raise `--keep` and lower `--speed`, then raise `--xfade`. A seam is capped at half the segment it lands in, so `--xfade` alone does nothing while `--keep` is small |
| `target "x" not found` | No `targets/x.json`. The message lists the targets that do exist |
| `target auth.password is not set` | The `env:` variable behind it is unset. The message names the variable; set it in `targets/<name>.local.json`, `/.env` or the shell |
| `this flow signs in, but the target has no auth block` | The flow has a `login` step but the target has no `auth`, or you forgot `--target` |
| Login typed into the wrong field | `auth.selectors.username` / `password` point at the wrong input. They are puppeteer selectors — `input[name="email"]`, not `btn:` |
| Take opens on the login page when it should not | `auth.start` is `signed-out` (the default). Set it to `signed-in` |
| `pre-take: the app is signed in but there is no way to sign out` | Add `userMenu` + `logoutItem` to `auth.selectors`, or set `auth.start` to `signed-in`, or delete `/profile/` |
| Script command not recognised | The error names the line. Commands are the ones in the step-2 table; `css #id` needs the `css` prefix |
| Generated scenario overwritten | `script.mjs` writes `scenarios/<name>.mjs` and refuses to clobber a file it did not generate. Use `-o` to write elsewhere |
| Beat shows skeletons | The driver waited on a heading that renders before data. Wait on content text instead |
| Chrome processes left running | Killed mid-take. `taskkill /IM chrome.exe /F` only kills every Chrome, so prefer closing the demo window; the driver cleans up on normal exit |
| Second run reuses stale login | `/profile/` persists between takes by design. Delete it for a cold start |
| Profile is signed out after every take | Fixed: the driver now closes Chrome cleanly so cookies flush. A hard `taskkill` loses unflushed session state, which silently signs the profile out |
| `clicking <sel> did not focus it` | `d.type` verified the click missed — a toast or overlay took it, or the layout moved. It retries once, then refuses to type rather than sending text to whatever has focus. Remove mid-beat `scroll` steps; they shift layout between measuring and clicking |
| Zoom regions all land on a text input | Expected when typing is the flow's only click. Framing an empty composer four times is worse than none — set `zoomRegions: []` in the project, or hand-author regions over the content |
| Cutting removed the payoff | Cuts are blind to meaning. After any aggressive cut, extract the *last* frame and confirm the final state still renders — an over-long cut can end the video mid-answer |
| ElevenLabs `402 paid_plan_required` | Free-tier keys cannot use library voices via the API — including the premade defaults. The key is valid (401 would mean invalid); either upgrade or use a voice the plan allows |
| ElevenLabs `401 missing_permissions` on quota/voices | Harmless. The key lacks `user_read`/`voices_read`; neither is needed to render speech |
| Narration desyncs after a cut | Should not happen — `assemble.mjs` shifts cues with the same maths as the cursor. If you hand-edited `*.narration.json`, re-derive it or re-apply the offsets |