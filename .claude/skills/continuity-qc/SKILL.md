---
name: continuity-qc
description: Check rendered frames against the bible for character, wardrobe, prop, palette and lighting drift. Use during QC (Phase 5).
---

# Continuity QC

- Compare each sampled frame with the bible entry for the characters present: face and hair, wardrobe, distinguishing marks, props.
- Check the palette and lighting against the bible's look, and time of day against the scene.
- Report only real mismatches. Each issue names the shot id, what differs and which bible field it contradicts.
- Return strict JSON: a list of issues with a severity (`minor` or `major`); an empty list means the shot passes.
- Never ask for the full script. Work from the frame, the bible entry and the shot's one-line summary.
