import { describe, expect, it } from "vitest";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { loadFilmConfig } from "../pipeline/config.js";
import { estimateCommand } from "../pipeline/estimate-command.js";
import { availableGenres, initCommand, initProject, TEMPLATES_DIR } from "../pipeline/init-command.js";
import { findRepoRoot } from "../local-tools/paths.js";
import { tmpRoot } from "./helpers.js";

describe("genre templates & examples", () => {
  it("validates every genre template against film.schema.json", () => {
    const genres = availableGenres();
    expect(genres).toEqual(["animation", "documentary", "horror", "noir", "sci-fi"]);
    for (const g of genres) {
      const film = loadFilmConfig(join(TEMPLATES_DIR, `${g}.yaml`));
      expect(film.genre).toBe(g);
    }
  });

  it("validates every example film.yaml against film.schema.json", () => {
    const dir = join(findRepoRoot(), "examples");
    const files = readdirSync(dir).filter((f) => f.endsWith(".yaml"));
    expect(files.length).toBeGreaterThanOrEqual(2);
    for (const f of files) {
      const film = loadFilmConfig(join(dir, f));
      expect(film.title.length).toBeGreaterThan(0);
    }
  });
});

describe("film init", () => {
  it("creates a schema-valid film.yaml from a genre template and overrides", () => {
    const dir = tmpRoot();
    const res = initProject({ dir, genre: "noir", title: "Midnight Reel", minutes: 3, budget: "cheap" });
    expect(existsSync(res.filmPath)).toBe(true);
    expect(res.film.title).toBe("Midnight Reel");
    expect(res.film.target_minutes).toBe(3);
    expect(res.film.budget).toBe("cheap");
    expect(res.film.look.grade).toBe("noir");

    // Refuses overwrite without --force
    expect(() => initProject({ dir, genre: "sci-fi" })).toThrow(/already exists/);
    // Allows overwrite with --force
    const forced = initProject({ dir, genre: "sci-fi", force: true });
    expect(forced.film.genre).toBe("sci-fi");
  });

  it("initCommand works via CLI and feeds cleanly into estimateCommand", () => {
    const dir = tmpRoot();
    const initLines: string[] = [];
    const code = initCommand(
      [dir, "--genre", "horror", "--title", "Subway Echo", "--minutes", "1"],
      (l) => initLines.push(l),
    );
    expect(code).toBe(0);
    expect(initLines.join("\n")).toContain("Subway Echo");

    const estLines: string[] = [];
    expect(estimateCommand([join(dir, "film.yaml")], (l) => estLines.push(l))).toBe(0);
    expect(estLines.join("\n")).toContain("Subway Echo");
  });

  it("rejects unknown genre or invalid --minutes", () => {
    const dir = tmpRoot();
    const lines: string[] = [];
    expect(initCommand([dir, "--genre", "western"], (l) => lines.push(l))).toBe(1);
    expect(lines.join("\n")).toContain("Unknown genre");

    lines.length = 0;
    expect(initCommand([dir, "--minutes", "90"], (l) => lines.push(l))).toBe(1);
    expect(lines.join("\n")).toContain("--minutes must be a number");
  });
});
