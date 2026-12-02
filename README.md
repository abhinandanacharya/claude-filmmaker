# AI Film Studio

An open-source **orchestration layer** that helps Claude users plan, render, QC, and assemble AI films up to 60 minutes.
Claude writes and directs; image/video/audio models (behind adapters) render; `ffmpeg` finishes and assembles.

> **Status: Complete (Phases 0–7).** All CLI commands (`init`, `estimate`, `plan`, `export`, `ingest`, `render`, `assemble`, `qc`, `cleanup`, `resume`), genre templates, local/Runway adapters, MCP server, and slash commands are implemented.

## Honest expectations
Output quality depends on the underlying image/video/audio models. Short sequences can look polished; a full hour depends on provider consistency. This project does not promise Hollywood-identical results.

## Prerequisites
- **Node.js 20+** (LTS)
- **ffmpeg** and **ffprobe** on your `PATH` (needed for rendering, finishing, and assembly):
  - Ubuntu/Debian: `sudo apt install ffmpeg`
  - macOS: `brew install ffmpeg`
  - Windows: `winget install ffmpeg`

## Quickstart: Produce the Sample Film

### 1. Install & verify
```bash
npm install
npm test
```

### 2. Create or inspect a film config
Start from the included sample [examples/film.yaml](examples/film.yaml), or scaffold a new one from a genre template (`sci-fi`, `noir`, `documentary`, `horror`, `animation`):
```bash
npm run film -- init my-film --genre noir --title "Midnight Reel" --minutes 1
```

### 3. Dry-run estimate (no API calls, no cost)
```bash
npm run estimate                                  # estimates examples/film.yaml
npm run film -- estimate examples/film.yaml --budget cheap
```
Set real model names and prices in `config/models.yaml` (verify them in the provider's official docs); until then costs show as `unknown`.

### 4. Plan the film (story -> bible -> scenes -> shot list)

**Option A — With an Anthropic API key:**
```bash
export ANTHROPIC_API_KEY=...            # never commit this (see .env.example)
npm run film -- plan examples/film.yaml --dir projects/last-signal
npm run film -- resume examples/film.yaml --dir projects/last-signal   # if interrupted
```

**Option B — Free manual mode (no API key, using claude.ai):**
```bash
npm run film -- export examples/film.yaml --dir projects/last-signal   # writes prompts/next.md
# Paste prompts/next.md into claude.ai and save the reply to prompts/reply.txt
npm run film -- ingest prompts/reply.txt examples/film.yaml --dir projects/last-signal
# Repeat export -> ingest until all planning stages are complete
```
Outputs land in `story/treatment.md`, `story/bible.json`, `story/scenes/NNN.md`, and `shots/NNN-MMM.json`. Finished work is never repeated, and identical model requests are answered from `.cache/` at no cost.

### 5. Render the film
By default, `config/providers.yaml` uses free local providers (`local-card` + `local-kenburns`) to build a playable animatic with `ffmpeg` at zero cost:
```bash
npm run film -- render examples/film.yaml --dir projects/last-signal --dry-run
npm run film -- render examples/film.yaml --dir projects/last-signal
```
For long-form films, render one chapter at a time or control parallelism:
```bash
npm run film -- render examples/film.yaml --dir projects/last-signal --chapter 1 --concurrency 2
```
If using a paid video provider (e.g. Runway in `config/providers.yaml`), `render` pauses after keyframes so you can inspect them and confirm spend with `--approve`.

### 6. Continuity QC & auto-fix
```bash
npm run film -- qc examples/film.yaml --dir projects/last-signal --dry-run
npm run film -- qc examples/film.yaml --dir projects/last-signal --fix
```
Checks keyframes against `story/bible.json` and writes `qc/report.json`. Passing `--fix` resets only failed shots and re-renders them.

### 7. Clean up intermediates (optional)
Once `final.mp4` is built:
```bash
npm run film -- cleanup examples/film.yaml --dir projects/last-signal --dry-run
npm run film -- cleanup examples/film.yaml --dir projects/last-signal
```

## MCP Server & Claude Code Slash Commands
- **MCP server**: Build (`npm run build`) and register `dist/local-tools/mcp-server.js` using [mcp/claude_desktop_config.example.json](mcp/claude_desktop_config.example.json). Exposes `film_status`, `film_estimate`, `film_export`, `film_ingest`, and `film_cleanup`.
- **Slash commands**: `.claude/commands/` provides `/film-estimate`, `/film-plan`, `/film-render`, `/film-qc`, `/film-export`, `/film-ingest`, and `/film-cleanup`.

## Acceptable Use, Provenance & Licensing
- **License**: MIT (see `package.json`).
- **Acceptable use**: No real-person likenesses without consent. Do not use this tool to deceive or impersonate.
- **Provenance**: See [docs/PROVENANCE_AND_LICENSING.md](docs/PROVENANCE_AND_LICENSING.md) for C2PA signing notes and audit trails.
- **Architecture**: See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) and `AI_AGENT_INSTRUCTION.md`.
