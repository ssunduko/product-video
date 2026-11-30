# config/

Settings the pipeline reads, kept generic because the repo is public: no app,
folder or channel is named here, only how to recognise each kind of place and
which `.env` variable holds it.

| File | What it is | Read by |
|---|---|---|
| [sources.json](sources.json) | How to recognise and read each kind of online feature source (a Google Drive folder of feature one-pagers, for now) and where each app's catalog lives. The source itself is in `.env` (`FEATURE_SOURCE`, for the app `FEATURE_SOURCE_APP` names). | `pipeline/memory.mjs`, the memory agent |
| [destinations.json](destinations.json) | Where finished videos can be published (a Google Drive folder, a YouTube channel) and how to read each from `.env` (`PUBLISH_DEST`, `PUBLISH_YOUTUBE_CHANNEL`). | `pipeline/publish.mjs` |

What the project knows (rules, lessons, feature catalogs and pages) is in
[`memory/`](../memory/README.md).
