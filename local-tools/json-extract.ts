/**
 * Pull the first complete JSON object or array out of a model reply, tolerating
 * code fences and stray prose around it. Throws a clear error otherwise.
 */
export function extractJson(reply: string): unknown {
  const start = reply.search(/[{[]/);
  if (start === -1) throw new Error("model reply contained no JSON");
  const open = reply[start];
  const close = open === "{" ? "}" : "]";
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < reply.length; i++) {
    const c = reply[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (c === "\\") escaped = true;
      else if (c === '"') inString = false;
      continue;
    }
    if (c === '"') inString = true;
    else if (c === open) depth++;
    else if (c === close) {
      depth--;
      if (depth === 0) {
        const slice = reply.slice(start, i + 1);
        try {
          return JSON.parse(slice);
        } catch (err) {
          throw new Error(`model reply had malformed JSON: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    }
  }
  throw new Error("model reply had incomplete JSON (cut off?)");
}

/** Remove a wrapping ``` fence (optionally ```markdown) from a Markdown reply. */
export function stripFences(reply: string): string {
  const m = reply.trim().match(/^```[a-z]*\n([\s\S]*?)\n```$/i);
  return (m?.[1] ?? reply).trim();
}
