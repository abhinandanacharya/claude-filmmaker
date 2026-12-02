import { describe, expect, it } from "vitest";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { estimateCommand } from "../pipeline/estimate-command.js";
import { tmpRoot } from "./helpers.js";

function run(args: string[]): { code: number; text: string } {
  const lines: string[] = [];
  const code = estimateCommand(args, (l) => lines.push(l));
  return { code, text: lines.join("\n") };
}

describe("film estimate", () => {
  it("prints per-stage token estimates for the example film and exits 0", () => {
    const { code, text } = run(["examples/film.yaml"]);
    expect(code).toBe(0);
    expect(text).toContain("Last Signal");
    expect(text).toContain("shots");
    expect(text).toContain("TOTAL (Claude)");
  });
  it("honors --budget", () => {
    const cheap = run(["examples/film.yaml", "--budget", "cheap"]);
    expect(cheap.code).toBe(0);
    expect(cheap.text).toContain('budget "cheap"');
  });
  it("rejects an unknown budget preset", () => {
    const r = run(["examples/film.yaml", "--budget", "lavish"]);
    expect(r.code).toBe(1);
    expect(r.text).toContain("Unknown budget");
  });
  it("tells the user when film.yaml is missing", () => {
    const r = run([join(tmpRoot(), "nope.yaml")]);
    expect(r.code).toBe(1);
    expect(r.text).toContain("Cannot find");
  });
  it("reports schema errors in film.yaml instead of crashing", () => {
    const p = join(tmpRoot(), "film.yaml");
    writeFileSync(p, "title: x\n");
    const r = run([p]);
    expect(r.code).toBe(1);
    expect(r.text).toContain("invalid");
  });
  it("rejects unknown flags with usage", () => {
    const r = run(["--nonsense"]);
    expect(r.code).toBe(1);
    expect(r.text).toContain("Usage");
  });
  it("prints usage for --help", () => {
    expect(run(["--help"])).toMatchObject({ code: 0 });
  });
});
