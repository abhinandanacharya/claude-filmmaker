import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { Media } from "../../local-tools/ffmpeg.js";
import type { Bible } from "../../local-tools/story.js";
import { validate } from "../../local-tools/validate.js";
import type { ImageProvider, VideoProvider } from "../../providers/index.js";
import type { FilmConfig } from "../config.js";

/** Bump when render logic changes so finished work is not wrongly reused. */
export const RENDER_VERSION = 1;

export interface Shot {
  id: string;
  scene: number;
  duration_sec: number;
  location: string;
  characters: string[];
  summary: string;
  keyframe_prompt: string;
  animate_prompt: string;
  chain_from_previous?: boolean;
}

export interface RenderContext {
  root: string;
  film: FilmConfig;
  bible: Bible;
  shots: Shot[];
  image: ImageProvider;
  video: VideoProvider;
  media: Media;
  size: { width: number; height: number };
  fps: number;
}

export const keyframePath = (id: string): string => `keyframes/${id}.png`;
export const chainFramePath = (id: string): string => `keyframes/${id}.chain.png`;
export const clipPath = (id: string): string => `clips/${id}.mp4`;
export const vfxPath = (id: string): string => `vfx/${id}.mp4`;
export const finalClipPath = (id: string): string => `final-clips/${id}.mp4`;
export const chapterPath = (chapter: number): string => `chapters/chapter-${String(chapter).padStart(3, "0")}.mp4`;
export const FINAL_PATH = "final.mp4";
export const DEFAULT_SCENES_PER_CHAPTER = 5;

export function chapterOfScene(scene: number, scenesPerChapter = DEFAULT_SCENES_PER_CHAPTER): number {
  return Math.max(1, Math.ceil(scene / Math.max(1, scenesPerChapter)));
}

export function shotsInChapter(shots: Shot[], chapter: number, scenesPerChapter = DEFAULT_SCENES_PER_CHAPTER): Shot[] {
  return shots.filter((s) => chapterOfScene(s.scene, scenesPerChapter) === chapter);
}

export const abs = (ctx: RenderContext, rel: string): string => join(ctx.root, rel);

/** Read and validate every shots/NNN-MMM.json, in order. */
export function loadShots(root: string): Shot[] {
  const dir = join(root, "shots");
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => /^\d{3}-\d{3}\.json$/.test(f))
    .sort()
    .map((f) => {
      const shot = JSON.parse(readFileSync(join(dir, f), "utf8")) as Shot;
      const result = validate("shot", shot);
      if (!result.valid) throw new Error(`shots/${f} is invalid: ${result.errors.join("; ")}`);
      return shot;
    });
}

export function taskShot(ctx: RenderContext, taskId: string, prefix: string): { shot: Shot; index: number } {
  const id = taskId.slice(prefix.length);
  const index = ctx.shots.findIndex((s) => s.id === id);
  const shot = ctx.shots[index];
  if (!shot) throw new Error(`no shot "${id}" for task ${taskId}`);
  return { shot, index };
}
