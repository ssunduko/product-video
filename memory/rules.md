# Rules

Standing rules from the product owner. They apply to every video unless the
rule names a target. Each has the reason it exists, so edge cases can be judged.

## Process

### Ask before applying QA fixes
After `qa.mjs` or the video-qa agent reports, show the verdict and the proposed
fixes, and wait for a yes before changing a trace, script or manifest,
re-rendering or re-recording.
*Why:* the Enhance agent instructions video went through ~9 re-takes where each
FAIL was applied straight away (2026-10-18). Also in `CLAUDE.md` and
`.claude/agents/video-qa.md`.

### Every new video is a new session
Before starting work on a new video (a new flow, trace or manifest), run
`node pipeline/memory.mjs session video <name> --session <id>`. Every session
ends with Claude extracting its facts, handoff, summary and proposed lessons
into the shared memory store (SessionEnd hook).
*Why:* the user wants each video's work attributable and summarized on its own
(2026-10-24).

### Publish only after final approval
A video is published (uploaded to its app's destination, link posted on its
ticket) only when its state is done and the user has said to publish it.
`publish.mjs upload` refuses without `--approved`. Never pass it without the
user's go-ahead for that video. Posting the Jira comment is part of publishing.
*Why:* the user set this on 2026-10-24.

### Approved videos also go to the app's YouTube channel
Publishing uploads to every configured destination: the Drive folder
(`PUBLISH_DEST`) and the YouTube channel (`PUBLISH_YOUTUBE_CHANNEL`). The same
final approval covers both; `publish.mjs` refuses YouTube unless its token signs
in as the configured channel. YouTube gets the full metadata (title,
description with chapters and contact line, tags, language, AI disclosure) and
the designed thumbnail (`PUBLISH_YOUTUBE_THUMBNAIL`, else the intro title card).
Show the user `publish.mjs check` before asking for approval. Post both links on
the ticket. Never upload a second copy of a video already on the channel
(`--replace-youtube`) without the user saying so for that video.
*Why:* the user asked for approved videos to go to the company YouTube channel
with all the metadata and the title image (2026-11-11).

### Every video is published in HD
At least 1920x1080, H.264 yuv420p. `publish.mjs` refuses anything less, for
Drive and YouTube alike; never work around it by re-encoding a smaller build
upward: rebuild at 1920x1080.
*Why:* the user asked for every video to be published in HD (2026-11-11).

### No app in a variable name
Configuration variables are generic (`PUBLISH_DEST`, `PUBLISH_YOUTUBE_CHANNEL`,
`FEATURE_SOURCE` with `FEATURE_SOURCE_APP`), never named after an app: the
repo is public. An app may appear in a value in `.env`, which is gitignored.
`docs/check.mjs` requires `.env` and `.env.example` to list the same names.
*Why:* the user asked for it (2026-11-11).

### A video is done only after both gates
`qa.mjs` PASS and a video-qa visual review with no FAIL. A qa.mjs PASS alone is
not done: an earlier take passed qa.mjs and still showed loading
spinners and personal data.
The user may still take a build that failed a gate. Only on their explicit
word, record it with `node pipeline/memory.mjs video accept <name> --reason
"<their words>" --findings <file>`. That puts the video in "accepted", which
publish.mjs allows, and never records a PASS.
*Why:* the user accepted a take with its open findings and asked to publish
it (2026-10-27).

### Every published video gets its YouTube folder
`publish.mjs upload` (or `publish.mjs youtube <name>` on its own) writes
`out/<name>/youtube/`: the video, thumbnail, subtitles, title, description
with chapters, tags, the Problems lines, metadata and a Studio checklist. Give
the manifest a `youtube.problems` list (one question per section card) so the
Problems field is filled. Point the user at that folder for the upload by hand
while the channel is out of the API's reach.
*Why:* the user asked for one folder with every YouTube asset (2026-11-30).

## Content

### Invent identifying details, never blur them
Real names and identifiers never reach the screen, and nothing is blurred or
masked in their place. Every one is replaced with an invented value that is
random yet fits its context, through the target's `replaceText` (text nodes
and input values, every format and every abbreviation the app draws):
- **People** (contacts, members, owners, reps): a random first and last name,
  the same one every time that person appears, initials and avatars to match
  (`Pat Lane` -> `Maya Brooks`, `PL` -> `MB`).
- **Phone numbers** of contacts: a random number in the reserved 555-01xx
  range, so it reaches no one. A test inbox's own number may show.
- **Inboxes:** at most one inbox is called `Sales Inbox` and at most one
  `Marketing Inbox` (the ones the flow uses). Every other inbox gets a random
  business name that fits a company's inbox list (`Support Line`,
  `Billing Desk`, `Demo Requests`), never a number suffix.
- **Everything else the account named:** tags, broadcasts, campaigns, AI
  agents, triggers, workflows, smart views, saved replies, custom fields,
  companies on contacts. Random, but as contextual as possible: a tag reads
  like a real sales tag (`Hot Lead`, `Demo Booked`), a broadcast like a real
  campaign (`Spring Sale Reminder`), an agent like a real assistant
  (`Lead Qualifier`). No test or debug names (`test-123`, `Delete Me`)
  and no real person's name inside any of them.
Check every load in review, not only the settled screen: an app can draw the
real value for a few frames before the swap (an `<input>` the app re-sets), or
draw it somewhere the swap does not reach (avatar initials).
A real name, number or account-named item on screen blocks publishing.
*Why:* an earlier take showed a real contact (2026-10-23); blurred fields look
broken in a feature video, so the user replaced the blur rule with invented
values (2026-11-08), and the same day asked for every name to be random yet
contextual, with only one Sales Inbox and one Marketing Inbox.
*Exceptions:* videos published under the old blur waiver are listed in
the app's `memory/features/<app>/README.md`; they are not
re-cut.

### Match the samples
`sample/` holds model videos (cards, outro, pacing, style). Compare new videos
against them during review. Its contents are app videos, so they are gitignored
and kept on disk: only the folder is in the repo. Only add a video there once it
passes both gates and has no personal data on screen.

### App-specific rules live with the app
Rules that hold for one app only (its start page, its outro) go in
`memory/features/<app>/README.md`, next to its catalog, so a private app's rules
stay private with it. Read that file before working on the app.

### Private apps stay out of the repo
An app whose target is gitignored is private. Its flows, traces, scripts,
manifests, catalog, video pages and brand files are gitignored too: add each new
one to `.git/info/exclude` (local, never committed) when you create it, so the
public `.gitignore` names no private app.
*Why:* the user asked for no private app assets in the repo (2026-10-23); the
repo is public.

### Words the voice gets wrong
Never "lives in" / "lives": the voice reads it as the plural of "life". Say
"Here is where you will find …" instead. Add others here as they come up.

### The narration ends on a positive affirmation
The last spoken line of every video (before the outro card) affirms what the
feature does for the viewer, in a positive, confident sentence ("Now you always
know exactly what happened to every call."). Never end on a step, a click or
an aside, and leave a short hold after it so the video does not stop
mid-thought.
*Why:* a take ended on a mechanical line and read as cut off; the user set this
rule on 2026-11-30.

### Never show a failed status
No call or message on screen may show a failed status ("Failed", a red cross,
"Not delivered", an error badge), not even in a list the flow only passes
through. Pick a view, inbox, filter or test data where nothing has failed, or
hide that indicator in the target if nothing else works. A failure the feature
itself is about is the only exception, and only on the user's word.
*Why:* a take passed a conversation list full of failed messages; the user set
this rule on 2026-11-30.

### Point only at what the line is about
Every red frame, zoom and click serves the line being spoken. No frame, ripple
or zoom on a control the viewer need not notice (zoom buttons, a message box,
an empty canvas), and no click the flow does not need: zoom a still panel with
the mouse wheel or a `zoom` step, never with clicks on the app's zoom
buttons. A red frame on the wrong element (one that covers the row it meant,
such as a message box) blocks the video.
*Why:* the user flagged red frames on a zoom-out, a needless click and, twice,
a red box on a message box as critical (2026-11-30).

### A beat that moves somewhere new says where first
When a beat opens a new place (a settings page, an inbox, a drawer), its first
line names how the viewer gets there ("In the inbox settings, open Calling,
then the call flow.") before it describes what is on screen.
*Why:* the user asked for the call flow beat to open on its settings
navigation (2026-11-30).

## Recording

### Red frames surround the text and its box, never cross them
Every red highlight frame is centred on what it points at and encloses the
text together with its surrounding box (the field, button, list row, menu
item or option it sits in). It never cuts through text, and never crosses
another box's border. Hover or click the row or field, not a bare text label;
the driver frames an element's visible container when the element is bare text
inside one (`frameBox` in driver.mjs). Check every frame in review.
*Why:* the user found many frames cutting through words and boxes on a
booking-agent video (2026-11-17).

### Close app popups in the script, not the target
Popups that belong to the account state (for example a plan-limit alert)
are closed by an `ifAppears` guard in the trace, not hidden through the
target's `hideSelectors`. `hideSelectors` is for banners unrelated to any flow.

### Live data: look, don't touch
Recording runs against a live account. Stop and ask before any step that sends,
creates, edits or deletes. Never click a tracked short link, because it
registers a real click. Open rows through a cell that isn't a link.

### Transitions: calm, not slow
The approved pace for camera moves, loads and scene changes (set in the
manifest's `env`, since the pipeline defaults are quicker):
`ZOOM_RAMP_MS` 880, `ZOOM_PAN_MS` 1040, `CURSOR_SPEED` 1.2,
`CARD_SECTION_XFADE` and `CARD_XFADE` 0.8, `TIGHTEN_XFADE_S` 0.55,
`AUTO_SPEED` 5, and about 3 s of picture after the last line
(`TIGHTEN_TAIL_S` 3). Nothing should jump (a zoom that snaps, a page that
flashes past) and nothing should drag.
*Why:* the user found the defaults jarring, then a 20% slower pace too slow,
and approved this one (2026-11-30).
