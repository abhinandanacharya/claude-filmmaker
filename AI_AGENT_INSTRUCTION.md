# AI_AGENT_INSTRUCTION.md

> Brief for the coding agent building **AI Film Studio**.
> Read this file fully before writing any code. Work one phase at a time and stop for review at each milestone.

---

## 1. Mission

Build an open-source repo, **ai-film-studio**, that helps Claude users create cinematic, VFX-grade AI films up to **60 minutes** long.

Claude cannot render video. This repo is an **orchestration layer**:

- Claude = writer, director, continuity supervisor.
- Image / video / audio models (behind adapters) = rendering.
- ffmpeg + local tools = finishing and assembly.

Input: a `film.yaml` (idea, genre, look, budget). Output: `final.mp4`.

---

## 2. Hard Requirements (non-negotiable)

1. **Never lose work to a limit error.**
   - Every stage writes validated output to disk.
   - On HTTP 429/529 or any Claude usage-limit message: mark the task `pending`, save position, back off (honor `retry-after`), wait for the reset if known, otherwise exit cleanly printing `Run: film resume`.
   - `film resume` continues from the first unfinished task and never repeats `done` tasks.
   - Do NOT try to bypass or evade usage limits. Survive them.
2. **Minimum tokens for the best result.**
   - Never send the full script. Build a compact **context pack** per task (see 5.3).
   - Strict JSON outputs, no prose.
   - Batch 10-20 shots per call within a scene.
   - Use local tools for deterministic work (spellcheck, validation, concat, grading).
   - Content-hash cache: identical input never triggers a second call.
   - Per-stage token budgets from config; `--dry-run` prints estimated tokens and cost.
3. **Route each task to the right model tier.**
   - `config/models.yaml` maps task type to a tier (`small` / `medium` / `large`); each tier maps to a concrete model name in ONE place.
   - Fallback chain when a model is rate-limited.
   - `--budget cheap|balanced|quality` presets.
4. **Free-user manual mode (no API key).**
   - `film export` writes the next pending task as `prompts/next.md` (with its minimal context pack).
   - User pastes into claude.ai, saves the reply to the named file, runs `film ingest`.
   - Same schema validation and checkpointing as API mode.
5. **Provider-agnostic.** Image/video/audio providers live behind adapter interfaces. Adding a provider must not require edits outside `providers/` and `config/providers.yaml`.

---

## 3. Tech Stack & Conventions

- **TypeScript on Node.js** (LTS). ESM. Strict mode.
- Test runner: Vitest (or Jest). Lint: ESLint + Prettier.
- Schemas: JSON Schema validated with Ajv (or Zod, but pick one and stay consistent).
- CLI: `commander` (or similar). Binary name: `film`.
- ffmpeg is called as a subprocess; check for it on startup and print a clear install hint if missing.
- No secrets in the repo. API keys come from environment variables; document them in `.env.example`.
- Keep dependencies minimal. Justify each new one in the PR/commit message.
- Small, focused commits with clear messages. One phase per branch if using git.

---

## 4. Repository Layout (create exactly this, adjust only with reason)

```
ai-film-studio/
├─ AI_AGENT_INSTRUCTION.md
├─ CLAUDE.md                  # runtime behavior rules for Claude in this repo
├─ README.md
├─ .env.example
├─ .claude/
│  ├─ skills/                 # screenwriting, shot-design, vfx-breakdown, continuity-qc
│  └─ commands/               # /treatment /bible /shotlist /render /qc /assemble /resume
├─ mcp/                       # MCP server: render, status, qc tools
├─ providers/
│  ├─ image/  video/  audio/  # one adapter per provider + shared interface
├─ pipeline/
│  ├─ checkpoint.ts           # atomic writes, state.json, resume
│  ├─ queue.ts                # task queue, retry, backoff
│  ├─ router.ts               # task -> model tier, fallback chain
│  ├─ context-pack.ts         # minimal per-task context builder
│  ├─ budget.ts               # token/cost estimates, dry-run
│  ├─ manual-mode.ts          # export / ingest
│  └─ stages/                 # one module per stage
├─ local-tools/               # spellcheck, validators, ffmpeg wrappers
├─ schemas/                   # film.yaml, bible.json, shot.json, state.json
├─ config/
│  ├─ models.yaml
│  └─ providers.yaml
├─ templates/                 # genre packs: sci-fi, noir, fantasy, action
├─ examples/                  # 60-second sample film
├─ tests/
└─ docs/
```

---

## 5. Specifications

### 5.1 Pipeline stages (each reads the previous stage's files)

| # | Stage | Output file(s) | Default tier |
|---|-------|----------------|--------------|
| 1 | Treatment | `story/treatment.md` | large |
| 2 | Bible (characters, locations, props, palette, lens/film-stock look) | `story/bible.json` | large |
| 3 | Scenes | `story/scenes/NNN.md` | medium |
| 4 | Shot list | `shots/NNN-MMM.json` | small (batched, template-first) |
| 5 | Keyframes | `keyframes/NNN-MMM.png` | image provider |
| 6 | Animate (image-to-video, last-frame chaining) | `clips/NNN-MMM.mp4` | video provider |
| 7 | VFX pass (compositing, mattes/plates, extensions) | `vfx/NNN-MMM.mp4` | local + provider |
| 8 | Finishing (upscale, interpolate, LUT grade, grain, stabilize) | `final-clips/NNN-MMM.mp4` | local |
| 9 | Audio (dialogue, score, foley, mix) | `audio/...` | audio providers |
| 10 | QC + assemble | `qc/report.json`, `final.mp4` | small (vision) + ffmpeg |

A 60-minute film is roughly 450-900 shots at 4-8 s per clip. Process in **chapters** so state, disk, and parallelism stay bounded.

### 5.2 `state.json`

Tracks every task:

```json
{
  "film_id": "string",
  "tasks": {
    "shot-003-017": {
      "stage": "animate",
      "status": "pending | running | done | failed",
      "attempts": 1,
      "input_hash": "sha256...",
      "output": "clips/003-017.mp4 | null",
      "error": "string | null",
      "updated_at": "ISO-8601"
    }
  }
}
```

Rules:
- Writes are **atomic**: write temp file, validate against schema, rename.
- A task is `done` only if its output file exists and validates.
- On resume, skip `done` tasks whose `input_hash` is unchanged; reset `running` tasks to `pending`.

### 5.3 Context pack (per shot)

Include ONLY:
- scene summary (<= 80 words)
- the 2-3 characters present (short bible entries)
- previous shot's one-line summary
- rolling "story so far" (~300 words)
- output JSON schema

Never include the full script or full bible unless the stage requires it (treatment, bible).

### 5.4 `config/models.yaml`

```yaml
tiers:
  small:  { model: "<set-in-one-place>" }
  medium: { model: "<set-in-one-place>" }
  large:  { model: "<set-in-one-place>" }

routing:
  spellcheck_format:   { tier: small,  prefer_local: true }
  shot_expansion:      { tier: small,  fallback: [small] }
  continuity_qc:       { tier: small,  vision: true }
  scene_writing:       { tier: medium, fallback: [small] }
  vfx_breakdown:       { tier: medium, fallback: [small] }
  treatment_and_bible: { tier: large,  fallback: [medium] }

presets:
  cheap:    { shift: -1 }
  balanced: { shift: 0 }
  quality:  { shift: +1 }
```

Do not hard-code model names anywhere else. Verify current model names, clip-length limits, and pricing from official provider docs before writing each adapter; they change often.

### 5.5 Provider adapter interface

```ts
interface Provider<Req, Res> {
  name: string;
  generate(req: Req): Promise<Res>;
  status(jobId: string): Promise<"queued" | "running" | "done" | "failed">;
  estimateCost(req: Req): { amount: number; currency: string };
  limits(): { maxClipSeconds?: number; rpm?: number; concurrency?: number };
}
```

Every adapter must map provider rate-limit errors to the shared `RateLimitError` so the queue can back off and resume.

### 5.6 CLI commands

`film init` · `film plan` · `film render [--chapter N]` · `film qc` · `film assemble` · `film resume` · `film export` · `film ingest <file>` · `film estimate` (alias for `--dry-run`)

---

## 6. Execution Plan

Complete one phase, run its tests, summarize what you did, and **stop for review** before starting the next.

**Phase 0 - Foundations**
- Scaffold repo, TypeScript, lint, tests, `.env.example`.
- Write all JSON schemas and `CLAUDE.md`.
- Done when: `npm test` passes schema validation tests.

**Phase 1 - Resilience core**
- `checkpoint.ts`, `state.json` handling, atomic writes.
- `queue.ts` with retry, exponential backoff + jitter, `retry-after` support.
- Content-hash cache.
- Done when: a simulated 429 mid-run resumes exactly where it stopped (integration test).

**Phase 2 - Token efficiency & routing**
- `router.ts`, `models.yaml` loading, fallback chain, budget presets.
- `context-pack.ts`, rolling story summary.
- `budget.ts` with `--dry-run`.
- Done when: dry-run prints per-stage token/cost estimates; context packs stay under configured limits in tests.

**Phase 3 - Writing stages**
- Treatment, bible, scenes, shot-list stages; Claude skills in `.claude/skills/`.
- Local spellcheck + validators.
- Done when: a 60-second idea becomes a schema-valid shot list with no manual edits.

**Phase 4 - Rendering**
- One image and one video adapter; last-frame chaining.
- ffmpeg assembly and finishing (LUT grade, grain).
- Done when: an end-to-end 60-second film renders from `film.yaml`.

**Phase 5 - QC & audio**
- Vision-based continuity QC against the bible; automatic regeneration of flagged shots.
- Audio adapters and mixing.
- Done when: QC detects and fixes a deliberately seeded continuity error.

**Phase 6 - Long-form scale**
- Chapter-based processing, concurrency limits, disk cleanup of intermediates.
- Manual mode (`export` / `ingest`), MCP server, slash commands.
- Done when: a 10-minute film completes with at least one forced interruption and a successful resume.

**Phase 7 - Polish & release**
- README, docs, examples, genre templates, licensing and provenance notes.
- Done when: a new user can produce the sample film following only the README.

---

## 7. Acceptance Criteria (global)

- An interruption at any point loses at most the single in-flight task.
- Re-running with unchanged inputs makes **zero** paid or Claude calls.
- No Claude call contains the full script (except treatment/bible stages).
- Dry-run estimate is available before any spending.
- Swapping a provider or model requires only config/adapter changes.
- Unit tests cover checkpointing, router, context packs, budget estimation; an integration test covers limit-error resume.
- No secrets committed; keys read from env only.

---

## 8. Rules of Engagement for the Agent

- **Ask before assuming** when a requirement is ambiguous; otherwise make the simplest choice and note it in the phase summary.
- **Do not skip tests.** Write tests alongside code.
- **Do not add features** outside this brief without asking.
- **Be honest in docs.** The README must state that output quality depends on the underlying models and must not promise Hollywood-identical results.
- **Ethics:** no real-person likenesses without consent; include an optional provenance/disclosure (C2PA) hook; add a clear acceptable-use note in the README.
- **Cost safety:** never trigger a paid provider call in tests. Use mocks/fixtures.
- At the end of each phase, output: what was built, how to run it, test results, open questions, and what the next phase will do.

---

## 9. Kickoff Prompt (copy into your coding agent)

> Read `AI_AGENT_INSTRUCTION.md` in this repo. Start with **Phase 0** only. Create the scaffold, schemas, and `CLAUDE.md`, write the tests, and stop with a short summary and any questions before beginning Phase 1.
