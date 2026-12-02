import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { randomBytes } from "node:crypto";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { validate } from "../local-tools/validate.js";

export const STAGES = [
  "treatment",
  "bible",
  "scenes",
  "shots",
  "keyframes",
  "animate",
  "vfx",
  "finishing",
  "audio",
  "qc_assemble",
] as const;

export type Stage = (typeof STAGES)[number];

export type Status = "pending" | "running" | "done" | "failed";

export interface Task {
  stage: Stage;
  status: Status;
  attempts: number;
  input_hash: string;
  output: string | null;
  error: string | null;
  updated_at: string;
}

export interface State {
  film_id: string;
  tasks: Record<string, Task>;
}

/** Write to a temp file, run `check` on what was written, then rename into place. */
export function atomicWriteFile(path: string, data: string, check?: (written: string) => void): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${randomBytes(4).toString("hex")}.tmp`;
  try {
    const fd = openSync(tmp, "w");
    try {
      writeFileSync(fd, data);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    if (check) check(readFileSync(tmp, "utf8"));
    renameSync(tmp, path);
  } catch (err) {
    try {
      unlinkSync(tmp);
    } catch {
      // temp file may not exist; nothing to clean up
    }
    throw err;
  }
}

function checkState(text: string): void {
  const result = validate("state", JSON.parse(text));
  if (!result.valid) throw new Error(`state.json failed validation: ${result.errors.join("; ")}`);
}

export interface CheckpointOptions {
  now?: () => Date;
}

/**
 * Durable task state for one film. Every change is validated against
 * schemas/state.schema.json and written atomically, so an interruption at any
 * point loses at most the single in-flight task.
 */
export class Checkpoint {
  readonly root: string;
  readonly statePath: string;
  private state: State;
  private readonly now: () => Date;

  constructor(root: string, filmId: string, opts: CheckpointOptions = {}) {
    this.root = resolve(root);
    this.statePath = join(this.root, "state.json");
    this.now = opts.now ?? (() => new Date());

    if (existsSync(this.statePath)) {
      const text = readFileSync(this.statePath, "utf8");
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        throw new Error(`state.json is not valid JSON: ${this.statePath}`);
      }
      const result = validate("state", parsed);
      if (!result.valid) throw new Error(`state.json failed validation: ${result.errors.join("; ")}`);
      this.state = parsed as State;
      if (this.state.film_id !== filmId) {
        throw new Error(`state.json belongs to film "${this.state.film_id}", not "${filmId}"`);
      }
      this.recover();
    } else {
      this.state = { film_id: filmId, tasks: {} };
    }
  }

  /** Reset `running` tasks, and `done` tasks whose output file has vanished, to `pending`. */
  private recover(): void {
    let changed = false;
    const tasks: Record<string, Task> = {};
    for (const [id, task] of Object.entries(this.state.tasks)) {
      const lostOutput = task.status === "done" && (!task.output || !existsSync(resolve(this.root, task.output)));
      if (task.status === "running" || lostOutput) {
        tasks[id] = { ...task, status: "pending", output: null, updated_at: this.now().toISOString() };
        changed = true;
      } else {
        tasks[id] = task;
      }
    }
    if (changed) this.commit({ ...this.state, tasks });
  }

  private commit(next: State): void {
    atomicWriteFile(this.statePath, `${JSON.stringify(next, null, 2)}\n`, checkState);
    this.state = next;
  }

  private put(id: string, task: Task): void {
    this.commit({ ...this.state, tasks: { ...this.state.tasks, [id]: task } });
  }

  private mustGet(id: string): Task {
    const task = this.state.tasks[id];
    if (!task) throw new Error(`unknown task: ${id}`);
    return task;
  }

  /**
   * Register a task. Unchanged input keeps its existing state (so `done` work is
   * skipped); changed input resets it to `pending`.
   */
  addTask(id: string, stage: Stage, inputHash: string): Task {
    const existing = this.state.tasks[id];
    if (existing && existing.input_hash === inputHash && existing.stage === stage) return existing;
    const task: Task = {
      stage,
      status: "pending",
      attempts: 0,
      input_hash: inputHash,
      output: null,
      error: null,
      updated_at: this.now().toISOString(),
    };
    this.put(id, task);
    return task;
  }

  get(id: string): Task {
    return this.mustGet(id);
  }

  has(id: string): boolean {
    return id in this.state.tasks;
  }

  /** The first unfinished task, in registration order. */
  nextPending(stages?: readonly Stage[]): string | undefined {
    return Object.entries(this.state.tasks).find(
      ([, t]) => t.status === "pending" && (!stages || stages.includes(t.stage)),
    )?.[0];
  }

  markRunning(id: string): Task {
    const t = this.mustGet(id);
    const task: Task = { ...t, status: "running", attempts: t.attempts + 1, updated_at: this.now().toISOString() };
    this.put(id, task);
    return task;
  }

  /**
   * A task is `done` only if its output file exists (and passes `checkOutput`, if given).
   * `output` is a path relative to the film root.
   */
  markDone(id: string, output: string, checkOutput?: (absolutePath: string) => void): Task {
    const t = this.mustGet(id);
    const abs = resolve(this.root, output);
    const rel = relative(this.root, abs);
    if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) {
      throw new Error(`output must stay inside the film root: ${output}`);
    }
    if (!existsSync(abs)) throw new Error(`cannot mark ${id} done: output file missing (${output})`);
    if (checkOutput) checkOutput(abs);
    const task: Task = { ...t, status: "done", output, error: null, updated_at: this.now().toISOString() };
    this.put(id, task);
    return task;
  }

  /** Return a task to `pending`. `refundAttempt` undoes the attempt (used for rate limits). */
  markPending(id: string, error: string | null = null, opts: { refundAttempt?: boolean } = {}): Task {
    const t = this.mustGet(id);
    const attempts = opts.refundAttempt ? Math.max(0, t.attempts - 1) : t.attempts;
    const task: Task = { ...t, status: "pending", attempts, error, updated_at: this.now().toISOString() };
    this.put(id, task);
    return task;
  }

  markFailed(id: string, error: string): Task {
    const t = this.mustGet(id);
    const task: Task = { ...t, status: "failed", error, updated_at: this.now().toISOString() };
    this.put(id, task);
    return task;
  }

  /** Put every `failed` task back to `pending` with a fresh attempt count. */
  retryFailed(): number {
    const tasks: Record<string, Task> = {};
    let n = 0;
    for (const [id, t] of Object.entries(this.state.tasks)) {
      if (t.status === "failed") {
        tasks[id] = { ...t, status: "pending", attempts: 0, error: null, updated_at: this.now().toISOString() };
        n++;
      } else tasks[id] = t;
    }
    if (n > 0) this.commit({ ...this.state, tasks });
    return n;
  }

  summary(): Record<Status, number> {
    const counts: Record<Status, number> = { pending: 0, running: 0, done: 0, failed: 0 };
    for (const t of Object.values(this.state.tasks)) counts[t.status]++;
    return counts;
  }

  snapshot(): State {
    return structuredClone(this.state);
  }
}
