import { describe, expect, it } from "vitest";
import { join } from "node:path";
import { ContentCache } from "../pipeline/cache.js";
import { tmpRoot } from "./helpers.js";

describe("ContentCache", () => {
  it("calls compute once for identical input, then serves from cache", async () => {
    const cache = new ContentCache(join(tmpRoot(), "cache"));
    const key = cache.key("shots", { scene: 1, text: "hello" });
    let calls = 0;
    const compute = async () => {
      calls++;
      return '{"ok":true}';
    };
    expect(await cache.getOrCompute(key, compute)).toEqual({ value: '{"ok":true}', cached: false });
    expect(await cache.getOrCompute(key, compute)).toEqual({ value: '{"ok":true}', cached: true });
    expect(calls).toBe(1);
  });

  it("persists across instances (new process)", async () => {
    const dir = join(tmpRoot(), "cache");
    const key = new ContentCache(dir).key("bible", { a: 1 });
    await new ContentCache(dir).getOrCompute(key, async () => "v");
    let calls = 0;
    const r = await new ContentCache(dir).getOrCompute(key, async () => {
      calls++;
      return "other";
    });
    expect(r).toEqual({ value: "v", cached: true });
    expect(calls).toBe(0);
  });

  it("gives different keys to different stages or inputs", () => {
    const c = new ContentCache(tmpRoot());
    expect(c.key("a", { x: 1 })).not.toBe(c.key("b", { x: 1 }));
    expect(c.key("a", { x: 1 })).not.toBe(c.key("a", { x: 2 }));
  });

  it("rejects keys that could escape the cache directory", () => {
    const c = new ContentCache(tmpRoot());
    expect(() => c.get("../../etc/passwd")).toThrow(/invalid cache key/);
  });
});
