export interface ProofreadResult {
  text: string;
  /** Mechanical fixes that were applied. */
  fixes: string[];
  /** Problems a human or a retry should look at; the text is left unchanged for these. */
  warnings: string[];
}

// Repeated words that are legitimate English or deliberate in dialogue.
const REPEAT_OK = new Set(["had", "that", "ha", "no", "bye", "tick", "knock", "very", "so"]);

/**
 * Zero-token text hygiene for generated prose: whitespace and punctuation
 * spacing, accidental repeated words, and leftover placeholders. This is NOT a
 * dictionary spellchecker (that needs an extra dependency); it catches the
 * mechanical slips that models and copy/paste commonly leave behind.
 */
export function proofread(input: string): ProofreadResult {
  const fixes: string[] = [];
  let text = input;

  const apply = (label: string, re: RegExp, replace: string | ((match: string, group: string) => string)): void => {
    const before = text;
    if (typeof replace === "string") {
      text = text.replace(re, replace);
    } else {
      text = text.replace(re, (match: string, group: string) => replace(match, group));
    }
    if (text !== before) fixes.push(label);
  };

  apply("normalised line endings", /\r\n?/g, "\n");
  apply("trimmed trailing spaces", /[ \t]+$/gm, "");
  apply("collapsed repeated spaces", /(\S)[ \t]{2,}(?=\S)/g, "$1 ");
  apply("removed space before punctuation", /(\S)[ \t]+([,.!?;:])(?=\s|$)/g, "$1$2");
  apply("collapsed repeated words", /\b([A-Za-z']+)[ \t]+\1\b/gi, (m, word) =>
    REPEAT_OK.has(word.toLowerCase()) ? m : word,
  );
  apply("collapsed extra blank lines", /\n{3,}/g, "\n\n");
  text = text.replace(/^\n+/, "").replace(/\s+$/, "") + "\n";

  const warnings: string[] = [];
  if (/\b(TODO|TBD|lorem ipsum)\b|\[insert[^\]]*\]|<set-in-one-place>/i.test(text)) {
    warnings.push("contains a placeholder (TODO / TBD / [insert ...])");
  }
  if (/\bas an ai\b/i.test(text)) warnings.push('contains assistant boilerplate ("as an AI")');
  const quotes = (text.match(/"/g) ?? []).length;
  if (quotes % 2 === 1) warnings.push("unbalanced double quotes");

  return { text, fixes, warnings };
}
