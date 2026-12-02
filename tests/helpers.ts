import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach } from "vitest";

const dirs: string[] = [];

/** Fresh temp film root, removed after each test. */
export function tmpRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), "film-test-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

/** Write a fake output file inside a film root and return its relative path. */
export function writeOutput(root: string, rel: string, content = "x"): string {
  const abs = join(root, rel);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, content);
  return rel;
}
