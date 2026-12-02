import { describe, expect, it } from "vitest";
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Checkpoint, atomicWriteFile } from "../pipeline/checkpoint.js";
import { hashInput } from "../pipeline/hash.js";
import { tmpRoot, writeOutput } from "./helpers.js";

const h = (n: number) => hashInput({ n });

describe("atomicWriteFile", () => {
  it("writes the file and leaves no temp files", () => {
    const root = tmpRoot();
    atomicWriteFile(join(root, "a.txt"), "hello");
    expect(readFileSync(join(root, "a.txt"), "utf8")).toBe("hello");
    expect(readdirSync(root).filter((f) => f.endsWith(".tmp"))).toEqual([]);
  });
  it("keeps the original file when the check rejects the new content", () => {
    const root = tmpRoot();
    const p = join(root, "a.txt");
    atomicWriteFile(p, "old");
    expect(() =>
      atomicWriteFile(p, "new", () => {
        throw new Error("bad");
      }),
    ).toThrow("bad");
    expect(readFileSync(p, "utf8")).toBe("old");
    expect(readdirSync(root).filter((f) => f.endsWith(".tmp"))).toEqual([]);
  });
});

describe("Checkpoint", () => {
  it("registers tasks as pending and persists them to a schema-valid state.json", () => {
    const root = tmpRoot();
    const cp = new Checkpoint(root, "film-1");
    cp.addTask("shot-001-001", "animate", h(1));
    const onDisk = JSON.parse(readFileSync(join(root, "state.json"), "utf8"));
    expect(onDisk.film_id).toBe("film-1");
    expect(onDisk.tasks["shot-001-001"].status).toBe("pending");
  });

  it("returns pending tasks in registration order", () => {
    const cp = new Checkpoint(tmpRoot(), "f");
    cp.addTask("shot-001-001", "animate", h(1));
    cp.addTask("shot-001-002", "animate", h(2));
    expect(cp.nextPending()).toBe("shot-001-001");
    cp.markRunning("shot-001-001");
    expect(cp.nextPending()).toBe("shot-001-002");
  });

  it("counts attempts when a task starts running", () => {
    const cp = new Checkpoint(tmpRoot(), "f");
    cp.addTask("shot-001-001", "animate", h(1));
    expect(cp.markRunning("shot-001-001").attempts).toBe(1);
    cp.markPending("shot-001-001", "oops");
    expect(cp.markRunning("shot-001-001").attempts).toBe(2);
  });

  it("refunds the attempt when asked (rate limits)", () => {
    const cp = new Checkpoint(tmpRoot(), "f");
    cp.addTask("shot-001-001", "animate", h(1));
    cp.markRunning("shot-001-001");
    expect(cp.markPending("shot-001-001", "429", { refundAttempt: true }).attempts).toBe(0);
  });

  it("refuses to mark a task done when its output file is missing", () => {
    const cp = new Checkpoint(tmpRoot(), "f");
    cp.addTask("shot-001-001", "animate", h(1));
    expect(() => cp.markDone("shot-001-001", "clips/001-001.mp4")).toThrow(/missing/);
    expect(cp.get("shot-001-001").status).toBe("pending");
  });

  it("refuses to mark a task done when output validation fails", () => {
    const root = tmpRoot();
    const cp = new Checkpoint(root, "f");
    cp.addTask("shot-001-001", "animate", h(1));
    writeOutput(root, "clips/001-001.mp4");
    expect(() =>
      cp.markDone("shot-001-001", "clips/001-001.mp4", () => {
        throw new Error("corrupt clip");
      }),
    ).toThrow("corrupt clip");
    expect(cp.get("shot-001-001").status).toBe("pending");
  });

  it("refuses outputs outside the film root", () => {
    const root = tmpRoot();
    const cp = new Checkpoint(root, "f");
    cp.addTask("shot-001-001", "animate", h(1));
    expect(() => cp.markDone("shot-001-001", "../escape.mp4")).toThrow(/inside the film root/);
  });

  it("marks done with the output path once the file exists", () => {
    const root = tmpRoot();
    const cp = new Checkpoint(root, "f");
    cp.addTask("shot-001-001", "animate", h(1));
    writeOutput(root, "clips/001-001.mp4");
    const t = cp.markDone("shot-001-001", "clips/001-001.mp4");
    expect(t.status).toBe("done");
    expect(t.output).toBe("clips/001-001.mp4");
  });

  it("survives a restart: state is reloaded from disk", () => {
    const root = tmpRoot();
    const a = new Checkpoint(root, "f");
    a.addTask("shot-001-001", "animate", h(1));
    writeOutput(root, "clips/001-001.mp4");
    a.markRunning("shot-001-001");
    a.markDone("shot-001-001", "clips/001-001.mp4");
    const b = new Checkpoint(root, "f");
    expect(b.get("shot-001-001").status).toBe("done");
  });

  it("resets `running` tasks to pending on load", () => {
    const root = tmpRoot();
    const a = new Checkpoint(root, "f");
    a.addTask("shot-001-001", "animate", h(1));
    a.markRunning("shot-001-001"); // simulated crash: never finished
    const b = new Checkpoint(root, "f");
    expect(b.get("shot-001-001").status).toBe("pending");
  });

  it("resets a `done` task to pending when its output file has disappeared", () => {
    const root = tmpRoot();
    const a = new Checkpoint(root, "f");
    a.addTask("shot-001-001", "animate", h(1));
    writeOutput(root, "clips/001-001.mp4");
    a.markDone("shot-001-001", "clips/001-001.mp4");
    rmSync(join(root, "clips/001-001.mp4"));
    const b = new Checkpoint(root, "f");
    expect(b.get("shot-001-001").status).toBe("pending");
    expect(b.get("shot-001-001").output).toBeNull();
  });

  it("keeps a done task when re-registered with an unchanged input hash", () => {
    const root = tmpRoot();
    const cp = new Checkpoint(root, "f");
    cp.addTask("shot-001-001", "animate", h(1));
    writeOutput(root, "clips/001-001.mp4");
    cp.markDone("shot-001-001", "clips/001-001.mp4");
    expect(cp.addTask("shot-001-001", "animate", h(1)).status).toBe("done");
  });

  it("resets a done task when its input hash changes", () => {
    const root = tmpRoot();
    const cp = new Checkpoint(root, "f");
    cp.addTask("shot-001-001", "animate", h(1));
    writeOutput(root, "clips/001-001.mp4");
    cp.markDone("shot-001-001", "clips/001-001.mp4");
    const t = cp.addTask("shot-001-001", "animate", h(2));
    expect(t.status).toBe("pending");
    expect(t.output).toBeNull();
    expect(t.attempts).toBe(0);
  });

  it("retryFailed puts failed tasks back to pending", () => {
    const cp = new Checkpoint(tmpRoot(), "f");
    cp.addTask("shot-001-001", "animate", h(1));
    cp.markRunning("shot-001-001");
    cp.markFailed("shot-001-001", "boom");
    expect(cp.retryFailed()).toBe(1);
    expect(cp.get("shot-001-001").status).toBe("pending");
    expect(cp.get("shot-001-001").attempts).toBe(0);
  });

  it("rejects a corrupt or schema-invalid state.json instead of overwriting it", () => {
    const root = tmpRoot();
    writeFileSync(join(root, "state.json"), "{not json");
    expect(() => new Checkpoint(root, "f")).toThrow(/not valid JSON/);
    writeFileSync(join(root, "state.json"), JSON.stringify({ film_id: "f", tasks: { "bad id": {} } }));
    expect(() => new Checkpoint(root, "f")).toThrow(/failed validation/);
    expect(existsSync(join(root, "state.json"))).toBe(true);
  });

  it("refuses a state.json that belongs to a different film", () => {
    const root = tmpRoot();
    new Checkpoint(root, "film-a").addTask("shot-001-001", "animate", h(1));
    expect(() => new Checkpoint(root, "film-b")).toThrow(/belongs to film/);
  });

  it("nextPending can be limited to certain stages", () => {
    const cp = new Checkpoint(tmpRoot(), "f");
    cp.addTask("treatment-main", "treatment", h(1));
    cp.addTask("shots-001-a", "shots", h(2));
    expect(cp.nextPending(["shots"])).toBe("shots-001-a");
    expect(cp.nextPending(["audio"])).toBeUndefined();
    expect(cp.nextPending()).toBe("treatment-main");
  });
});
