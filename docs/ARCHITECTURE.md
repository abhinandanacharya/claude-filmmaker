# Architecture Overview

AI Film Studio is an orchestration layer that separates **planning**, **rendering**, **quality control**, and **assembly** into resumable, schema-validated stages.

## Pipeline Stages

1. **Planning (`film plan` or `film export` / `film ingest`)**
   - `treatment`: Generates `story/treatment.md` with a numbered scene outline.
   - `bible`: Generates `story/bible.json` (characters, locations, props, colour palette, look) validated against `schemas/bible.schema.json`.
   - `scenes`: Writes `story/scenes/NNN.md` one scene at a time using a rolling summary (`storySoFar`) rather than the full script.
   - `shots`: Expands each scene into batches of `shots/NNN-MMM.json` using minimal context packs (`pipeline/context-pack.ts`) and validates against `schemas/shot.schema.json`.

2. **Rendering (`film render` / `film assemble`)**
   - `keyframes`: Generates `keyframes/NNN-MMM.png` via `ImageProvider` (concurrent up to provider limit or `--concurrency`).
   - `animate`: Generates `clips/NNN-MMM.mp4` via `VideoProvider`; when `chain_from_previous` is true, extracts the previous clip's last frame via `ffmpeg` and passes it as the first frame.
   - `finishing`: Applies aspect ratio scaling/cropping, named colour grade or `.cube` LUT, and film grain into `final-clips/NNN-MMM.mp4`.
   - `qc_assemble`: Concatenates finished clips into `final.mp4` (or `chapters/chapter-NNN.mp4` when `--chapter N` is used).

3. **Quality Control (`film qc`)**
   - Sends keyframes to the `continuity_qc` vision route to check against `story/bible.json`, writing `qc/report.json`.
   - `--fix` invalidates only failed shots in `state.json` and re-runs `film render`.

## Resilience & Cost Control
- **Checkpoint (`state.json`)**: Every task stores a SHA-256 `input_hash`. Completed tasks with unchanged inputs are never repeated.
- **Content-hash cache (`.cache/`)**: Identical LLM requests return cached responses at zero cost.
- **Rate-limit queue (`pipeline/queue.ts`)**: Respects `retry-after` headers, applies exponential backoff with jitter, and pauses cleanly for `film resume`.
