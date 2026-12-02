---
name: shot-design
description: Expand a scene into a schema-valid list of 4-8 second image-to-video shots. Use when producing shots/NNN-MMM.json.
---

# Shot design

- One shot = one continuous 4-8 second clip (hard cap 15 s) that a video model can render from a single keyframe.
- Vary shot size (wide, medium, close-up, insert) and movement across the scene; start with an establishing wide when the location changes.
- One clear action per shot. Split anything complicated into two shots instead of asking one clip to do too much.
- `keyframe_prompt` describes the still: subject, framing, lighting, palette. Reuse the bible's style guide wording so every keyframe matches.
- `animate_prompt` describes only the motion: subject movement and camera move. Do not repeat the still's details.
- Set `chain_from_previous` to true when the shot continues the previous shot's action, so it starts from that shot's last frame.
- `summary` is one line (at most 200 characters); it becomes the next shot's context.
- Use only the scene's characters and the scene's location id. Reply with strict JSON, `{"shots":[...]}`, no `id` or `scene` fields.
