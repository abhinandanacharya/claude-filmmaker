#!/usr/bin/env node
import { existsSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { Checkpoint } from "../pipeline/checkpoint.js";
import { cleanupIntermediates } from "../pipeline/cleanup.js";
import { loadBudgetsConfig, loadFilmConfig } from "../pipeline/config.js";
import { estimateCommand } from "../pipeline/estimate-command.js";
import { exportNextPrompt, ingestReply } from "../pipeline/manual-mode.js";
import { slugify } from "../pipeline/plan.js";
import { loadQcReport } from "../pipeline/stages/qc-vision.js";

export interface JsonRpcRequest {
  jsonrpc: "2.0";
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string };
}

export const MCP_TOOLS = [
  {
    name: "film_status",
    description: "Read checkpoint task counts and QC status for a film project.",
    inputSchema: {
      type: "object",
      properties: {
        dir: { type: "string", description: "Project folder (e.g. projects/last-signal)" },
        film: { type: "string", description: "Path to film.yaml (used if dir is omitted)" },
      },
    },
  },
  {
    name: "film_estimate",
    description: "Run a dry-run token and cost estimate for a film.yaml.",
    inputSchema: {
      type: "object",
      properties: {
        film: { type: "string", description: "Path to film.yaml (default: film.yaml)" },
        budget: { type: "string", enum: ["cheap", "balanced", "quality"] },
      },
    },
  },
  {
    name: "film_export",
    description: "Export the next pending planning task to prompts/next.md for manual mode.",
    inputSchema: {
      type: "object",
      required: ["film"],
      properties: {
        film: { type: "string", description: "Path to film.yaml" },
        dir: { type: "string", description: "Project folder (optional)" },
      },
    },
  },
  {
    name: "film_ingest",
    description: "Validate and commit a manual model reply for the current pending task.",
    inputSchema: {
      type: "object",
      required: ["film", "reply"],
      properties: {
        film: { type: "string", description: "Path to film.yaml" },
        dir: { type: "string", description: "Project folder (optional)" },
        reply: { type: "string", description: "The raw model reply text" },
      },
    },
  },
  {
    name: "film_cleanup",
    description: "Remove intermediate render directories once final.mp4 exists.",
    inputSchema: {
      type: "object",
      required: ["dir"],
      properties: {
        dir: { type: "string", description: "Project folder" },
        dryRun: { type: "boolean", description: "Preview without deleting" },
        includeCache: { type: "boolean", description: "Also remove .cache/" },
      },
    },
  },
] as const;

function resolveProjectRoot(args: Record<string, unknown>): string {
  if (typeof args.dir === "string" && args.dir.length > 0) return args.dir;
  const filmPath = typeof args.film === "string" && args.film.length > 0 ? args.film : "film.yaml";
  const film = loadFilmConfig(filmPath);
  return join("projects", slugify(film.title));
}

function textResult(text: string, isError = false) {
  return { content: [{ type: "text", text }], ...(isError ? { isError: true } : {}) };
}

function callTool(name: string, args: Record<string, unknown>) {
  if (name === "film_status") {
    const root = resolveProjectRoot(args);
    const stateFile = join(root, "state.json");
    if (!existsSync(stateFile)) return textResult(JSON.stringify({ root, initialized: false }, null, 2));
    const store = new Checkpoint(root, "status");
    const summary = store.summary();
    const qc = loadQcReport(root);
    return textResult(
      JSON.stringify(
        {
          root,
          initialized: true,
          tasks: summary,
          qc: qc ? { passed: qc.passed, checked_at: qc.checked_at, shots: qc.shots.length } : null,
        },
        null,
        2,
      ),
    );
  }

  if (name === "film_estimate") {
    const argv = [typeof args.film === "string" ? args.film : "film.yaml"];
    if (typeof args.budget === "string") argv.push("--budget", args.budget);
    const lines: string[] = [];
    const code = estimateCommand(argv, (l) => lines.push(l));
    return textResult(lines.join("\n"), code !== 0);
  }

  if (name === "film_export") {
    const filmPath = String(args.film);
    const film = loadFilmConfig(filmPath);
    const root = typeof args.dir === "string" ? args.dir : join("projects", slugify(film.title));
    const res = exportNextPrompt({ root, film, budgets: loadBudgetsConfig() });
    return textResult(JSON.stringify(res, null, 2));
  }

  if (name === "film_ingest") {
    const filmPath = String(args.film);
    const film = loadFilmConfig(filmPath);
    const root = typeof args.dir === "string" ? args.dir : join("projects", slugify(film.title));
    const res = ingestReply({ root, film, budgets: loadBudgetsConfig(), replyText: String(args.reply) });
    return textResult(JSON.stringify(res, null, 2));
  }

  if (name === "film_cleanup") {
    const res = cleanupIntermediates({
      root: String(args.dir),
      dryRun: args.dryRun === true,
      includeCache: args.includeCache === true,
    });
    return textResult(JSON.stringify(res, null, 2));
  }

  return textResult(`Unknown tool: ${name}`, true);
}

/** Handle a single JSON-RPC 2.0 MCP request; returns null for notifications. */
export function handleMcpRequest(req: JsonRpcRequest): JsonRpcResponse | null {
  if (req.id === undefined) return null; // notification
  const id = req.id;

  if (req.method === "initialize") {
    return {
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: "2024-11-05",
        capabilities: { tools: {} },
        serverInfo: { name: "ai-film-studio", version: "0.0.1" },
      },
    };
  }

  if (req.method === "tools/list") {
    return { jsonrpc: "2.0", id, result: { tools: MCP_TOOLS } };
  }

  if (req.method === "tools/call") {
    const params = req.params ?? {};
    const name = typeof params.name === "string" ? params.name : "";
    const args = (typeof params.arguments === "object" && params.arguments !== null ? params.arguments : {}) as Record<
      string,
      unknown
    >;
    try {
      return { jsonrpc: "2.0", id, result: callTool(name, args) };
    } catch (err) {
      return { jsonrpc: "2.0", id, result: textResult(err instanceof Error ? err.message : String(err), true) };
    }
  }

  return { jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${req.method}` } };
}

function startStdioServer(): void {
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on("line", (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    try {
      const req = JSON.parse(trimmed) as JsonRpcRequest;
      const res = handleMcpRequest(req);
      if (res) process.stdout.write(`${JSON.stringify(res)}\n`);
    } catch (err) {
      const res: JsonRpcResponse = {
        jsonrpc: "2.0",
        id: null,
        error: { code: -32700, message: err instanceof Error ? err.message : "Parse error" },
      };
      process.stdout.write(`${JSON.stringify(res)}\n`);
    }
  });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  startStdioServer();
}
