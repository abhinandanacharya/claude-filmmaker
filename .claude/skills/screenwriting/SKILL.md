---
name: screenwriting
description: Write treatments, scene outlines and scenes for AI-rendered films. Use when drafting story/treatment.md or story/scenes/NNN.md.
---

# Screenwriting for AI film

- Write for the camera: every beat must be something a viewer can see or hear. Cut inner monologue that cannot be filmed.
- Keep each scene to one location and a small cast (at most 3 characters on screen). Rendering models handle few subjects far better than crowds.
- Treatment: three-act shape, clear want and obstacle for the lead, a visual motif that returns. End with `## Scene outline` listing exactly the requested number of scenes, numbered, one sentence each.
- Scene: sluglines (INT./EXT. LOCATION - TIME), short action lines, brief dialogue. Dialogue is spoken later by audio models, so keep lines short and speakable.
- Scene summary (at most 80 words) names the key beats and the emotional turn. It is reused as context for every shot in the scene, so make it specific.
- Use only character and location ids from the bible. Never add new ones mid-film.
- Output exactly the format the task asks for: no preamble, no commentary.
