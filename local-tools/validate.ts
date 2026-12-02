import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { findRepoRoot } from "./paths.js";

// Ajv and ajv-formats are CommonJS packages whose default exports are typed
// inconsistently under NodeNext. Load them via createRequire and give them
// minimal local types so this module typechecks the same everywhere.
interface ValidateFn {
  (data: unknown): boolean;
  errors?: { instancePath: string; message?: string }[] | null;
}
interface AjvInstance {
  compile(schema: object): ValidateFn;
}

const cjsRequire = createRequire(import.meta.url);
const Ajv2020 = cjsRequire("ajv/dist/2020.js") as new (opts: object) => AjvInstance;
const addFormats = cjsRequire("ajv-formats") as (ajv: AjvInstance) => unknown;

export type SchemaName = "film" | "bible" | "shot" | "state" | "models" | "budgets" | "scene" | "providers" | "qc-report";

export interface ValidationResult {
  valid: boolean;
  errors: string[];
}

const ajv = new Ajv2020({ allErrors: true, strict: true });
addFormats(ajv);

const validators = new Map<SchemaName, ValidateFn>();

function getValidator(name: SchemaName): ValidateFn {
  let v = validators.get(name);
  if (!v) {
    const schema = JSON.parse(readFileSync(join(findRepoRoot(), "schemas", `${name}.schema.json`), "utf8"));
    v = ajv.compile(schema);
    validators.set(name, v);
  }
  return v;
}

/** Validate data against one of the repo schemas. Pure, local, zero token cost. */
export function validate(name: SchemaName, data: unknown): ValidationResult {
  const v = getValidator(name);
  const valid = v(data);
  const errors = valid
    ? []
    : (v.errors ?? []).map((e) => `${e.instancePath || "/"} ${e.message ?? "invalid"}`);
  return { valid, errors };
}
