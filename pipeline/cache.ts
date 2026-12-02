import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { atomicWriteFile } from "./checkpoint.js";
import { hashInput } from "./hash.js";

/**
 * Content-hash cache: identical input never triggers a second (paid) call.
 * Values are strings (e.g. a model's JSON reply); binary outputs are tracked by
 * the checkpoint's output file instead.
 */
export class ContentCache {
  readonly dir: string;

  constructor(dir: string) {
    this.dir = dir;
  }

  /** Cache key for a stage + its exact input. */
  key(stage: string, input: unknown): string {
    return hashInput({ stage, input });
  }

  private path(key: string): string {
    if (!/^[a-f0-9]{64}$/.test(key)) throw new Error(`invalid cache key: ${key}`);
    return join(this.dir, `${key}.json`);
  }

  get(key: string): string | undefined {
    const p = this.path(key);
    if (!existsSync(p)) return undefined;
    try {
      const parsed = JSON.parse(readFileSync(p, "utf8")) as { value?: unknown };
      return typeof parsed.value === "string" ? parsed.value : undefined;
    } catch {
      return undefined; // corrupt entry: treat as a miss
    }
  }

  set(key: string, value: string): void {
    atomicWriteFile(this.path(key), JSON.stringify({ value }));
  }

  /** Return the cached value, or call `compute` once and cache its result. */
  async getOrCompute(
    key: string,
    compute: () => Promise<string>,
  ): Promise<{ value: string; cached: boolean }> {
    const hit = this.get(key);
    if (hit !== undefined) return { value: hit, cached: true };
    const value = await compute();
    this.set(key, value);
    return { value, cached: false };
  }
}
