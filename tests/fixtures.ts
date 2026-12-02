export const validFilm = {
  title: "Last Signal",
  idea: "A lighthouse keeper on a remote moon hears her own message answered.",
  target_minutes: 1,
  genre: "sci-fi",
  look: { aspect: "2.39:1", lens: "anamorphic", grade: "teal-orange", grain: "35mm" },
  budget: "balanced",
};

export const validBible = {
  characters: [
    {
      id: "mara",
      name: "Mara Voss",
      short: "Weathered lighthouse keeper in her 50s, calm, guarded.",
      appearance: "Short grey hair, deep-set eyes, scar over left brow.",
    },
  ],
  locations: [{ id: "beacon-room", name: "Beacon Room", description: "Circular glass room, cold light." }],
  props: [{ id: "radio", name: "Old radio", description: "Brass dials, cracked casing." }],
  palette: { primary: ["#0b3c49"], secondary: ["#d98e04"], accent: ["#f2f2f2"] },
  look: { lens: "anamorphic 40mm", film_stock: "35mm tungsten", lighting: "low-key, practical sources" },
};

export const validShot = {
  id: "001-001",
  scene: 1,
  duration_sec: 6,
  camera: { size: "wide", lens_mm: 35, movement: "dolly-in", angle: "eye-level" },
  location: "beacon-room",
  characters: ["mara"],
  action: "Mara stands at the window as the beam sweeps across dust.",
  summary: "Mara watches the beam sweep the empty moonscape.",
  keyframe_prompt: "Wide shot, Mara at a glass window, cold teal light, anamorphic flare.",
  animate_prompt: "Slow dolly in; beam sweeps across dust motes.",
};

export interface TaskDoc {
  stage: string;
  status: string;
  attempts: number;
  input_hash: string;
  output: string | null;
  error: string | null;
  updated_at: string;
}
export interface StateDoc {
  film_id: string;
  tasks: Record<string, TaskDoc>;
}

export const validState: StateDoc = {
  film_id: "last-signal",
  tasks: {
    "shot-001-001": {
      stage: "animate",
      status: "pending",
      attempts: 0,
      input_hash: "a".repeat(64),
      output: null,
      error: null,
      updated_at: "2026-11-27T10:00:00Z",
    },
  },
};
