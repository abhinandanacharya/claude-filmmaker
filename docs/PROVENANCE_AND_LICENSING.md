# Provenance & Licensing

## Project License
AI Film Studio is released under the **MIT License** (see `package.json`).

## Third-Party Model & Provider Terms
- **Anthropic (Claude)**: Writing, shot-design, and vision QC calls are subject to Anthropic's Commercial/Consumer Terms and Usage Policy.
- **Image / Video / Audio Providers** (e.g. Runway): Generated media is subject to each provider's terms of service, rate limits, and content policies.
- **ffmpeg**: Invoked as an external subprocess on your system `PATH`; it is not bundled into this repository.

## Acceptable Use
- **No non-consensual likenesses**: Do not generate or animate real people's faces or voices without their explicit consent.
- **No deception or impersonation**: Do not use generated films to mislead viewers about real events or impersonate real individuals.

## Content Credentials / Provenance (C2PA Hook)
When publishing AI-generated films, you should preserve or attach provenance metadata so viewers know how the media was produced:

1. **Per-project audit trail**: Every project folder retains `film.yaml`, `story/bible.json`, `shots/*.json`, `state.json`, and `qc/report.json`, giving a complete record of prompts, model tiers, and provider adapters used.
2. **External C2PA signing**: After `final.mp4` is assembled, you can sign it with the open-source `c2patool` CLI (if installed) using a manifest that records the AI providers listed in `config/providers.yaml`:
   ```bash
   # Example post-render provenance step (requires c2patool)
   c2patool projects/last-signal/final.mp4 -m manifest.json -o projects/last-signal/final.c2pa.mp4
   ```
3. **Disclosure**: Include a clear credit or metadata tag noting which stages used AI generation.
