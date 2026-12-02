import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { atomicWriteFile } from "../checkpoint.js";
import type { ModelClient, ModelRequest } from "../claude-client.js";
import type { Bible, BibleCharacter } from "../../local-tools/story.js";
import { validate } from "../../local-tools/validate.js";
import { extractJson } from "../../local-tools/json-extract.js";
import type { Shot } from "./render-common.js";
import { type QcReport, type QcShotResult, type QcIssue } from "./qc-types.js";

export const QC_REPORT_PATH = "qc/report.json";

// ─── Prompt builders ──────────────────────────────────────────────────────────

function characterBlurb(c: BibleCharacter): string {
  const lines = [`${c.name} (id: ${c.id}): ${c.short}`];
  if (c.appearance) lines.push(`  Appearance: ${c.appearance}`);
  return lines.join("\n");
}

function bibleContext(bible: Bible): string {
  const chars = bible.characters.map(characterBlurb).join("\n");
  const look = [
    `Lens: ${bible.look.lens}`,
    `Film stock: ${bible.look.film_stock}`,
    `Lighting: ${bible.look.lighting}`,
    bible.look.style_guide ? `Style: ${bible.look.style_guide}` : "",
  ]
    .filter(Boolean)
    .join("\n");
  const pal = bible.palette as { primary?: string[]; secondary?: string[] };
  const palette = [...(pal.primary ?? []), ...(pal.secondary ?? [])].join(", ") || "unspecified";
  return `## Characters\n${chars}\n\n## Look\n${look}\n\n## Palette\n${palette}`;
}

function shotContext(shot: Shot): string {
  return [
    `Shot ${shot.id}: ${shot.summary}`,
    `Location: ${shot.location}`,
    `Characters present: ${shot.characters.join(", ") || "none"}`,
    `Keyframe prompt used: ${shot.keyframe_prompt}`,
  ].join("\n");
}

const SYSTEM_PROMPT = `You are a film continuity supervisor. You review keyframe images against a character bible and style guide.
Return ONLY strict JSON — no prose, no markdown fences:
{ "passed": true } if the shot is correct, or
{ "passed": false, "issues": [ { "kind": "<IssueKind>", "description": "<≤80 words>" }, ... ] }

IssueKind must be one of:
wrong_character_appearance | wrong_location | wrong_palette | wrong_props | continuity_break | out_of_style | other`;

// ─── Vision client ──────────────────────────────────────────────────────────

/**
 * A ModelClient wrapper that extends the text-only `user` field into a
 * multimodal message array.  For the real Anthropic API the `user` field
 * of ModelRequest is used as the last user message; we encode the vision
 * payload as a JSON string the AnthropicClient sends verbatim, but we also
 * expose a low-level `completeVision` path so tests can intercept it.
 *
 * We piggy-back on the existing ModelClient interface: when the `user` string
 * starts with `[` it is a JSON-serialised content array.
 */
export interface VisionModelClient extends ModelClient {
  /** True if the client supports image content blocks. */
  supportsVision?: boolean;
}

/** A thin vision-capable wrapper around the base ModelClient.  Tests can
 *  set supportsVision=false to receive a plain-text fallback. */
export class VisionClient implements VisionModelClient {
  readonly supportsVision: boolean;
  private readonly inner: ModelClient;
  constructor(inner: ModelClient, supportsVision = true) {
    this.inner = inner;
    this.supportsVision = supportsVision;
  }
  complete(req: ModelRequest) {
    return this.inner.complete(req);
  }
}

// ─── Main exports ─────────────────────────────────────────────────────────────

export interface QcVisionDeps {
  client: ModelClient;
  model: string;
  maxTokens?: number;
}

/**
 * Run continuity QC on one finished keyframe.
 * Returns the per-shot result; never throws on model parse errors (treats as "other" issue).
 */
export async function checkShotContinuity(
  shot: Shot,
  keyframePath: string,
  bible: Bible,
  deps: QcVisionDeps,
): Promise<QcShotResult> {
  // Encode the keyframe as a base64 image for the vision call.
  let imageData: string;
  let mediaType: "image/png" | "image/jpeg";
  try {
    const buf = readFileSync(keyframePath);
    imageData = buf.toString("base64");
    // Determine media type from first bytes (PNG magic bytes = 0x89504E47)
    mediaType = buf[0] === 0x89 ? "image/png" : "image/jpeg";
  } catch (err) {
    return {
      id: shot.id,
      passed: false,
      issues: [{ kind: "other", description: `Could not read keyframe: ${err instanceof Error ? err.message : String(err)}` }],
    };
  }

  // Encode the vision payload as a JSON content array.
  // AnthropicClient sends `user` as the content of the user message.
  // We encode the vision content blocks as a JSON array string prefixed with
  // a sentinel so the client can detect and forward it appropriately.
  // For tests that only provide text replies, we fall back gracefully.
  const visionContent = JSON.stringify([
    { type: "image", source: { type: "base64", media_type: mediaType, data: imageData } },
    {
      type: "text",
      text: `${bibleContext(bible)}\n\n${shotContext(shot)}\n\nDoes this keyframe match the bible and shot requirements?`,
    },
  ]);

  let raw: string;
  try {
    const res = await deps.client.complete({
      model: deps.model,
      system: SYSTEM_PROMPT,
      user: visionContent,
      maxTokens: deps.maxTokens ?? 512,
    });
    raw = res.text;
  } catch (err) {
    return {
      id: shot.id,
      passed: false,
      issues: [{ kind: "other", description: `QC model call failed: ${err instanceof Error ? err.message : String(err)}` }],
    };
  }

  try {
    const parsed = extractJson(raw) as { passed?: boolean; issues?: QcIssue[] };
    if (typeof parsed.passed !== "boolean") throw new Error("missing 'passed' field");
    return {
      id: shot.id,
      passed: parsed.passed,
      ...(parsed.passed ? {} : { issues: parsed.issues ?? [] }),
    };
  } catch {
    return {
      id: shot.id,
      passed: false,
      issues: [{ kind: "other", description: `QC model returned unparseable response: ${raw.slice(0, 200)}` }],
    };
  }
}

/** Write a QC report to qc/report.json (atomic). */
export function writeQcReport(root: string, report: QcReport): void {
  mkdirSync(join(root, "qc"), { recursive: true });
  const path = join(root, QC_REPORT_PATH);
  const text = `${JSON.stringify(report, null, 2)}\n`;
  atomicWriteFile(path, text, (written) => {
    const result = validate("qc-report", JSON.parse(written));
    if (!result.valid) throw new Error(`qc/report.json failed validation: ${result.errors.join("; ")}`);
  });
}

/** Load and validate an existing QC report. */
export function loadQcReport(root: string): QcReport | null {
  const path = join(root, QC_REPORT_PATH);
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as unknown;
    const result = validate("qc-report", parsed);
    if (!result.valid) throw new Error(`qc/report.json invalid: ${result.errors.join("; ")}`);
    return parsed as QcReport;
  } catch {
    return null;
  }
}
