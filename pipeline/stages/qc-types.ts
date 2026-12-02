/**
 * QC issue kinds — a subset understood by both the vision prompt and the
 * schema.  Extend the enum in schemas/qc-report.schema.json at the same time.
 */
export type IssueKind =
  | "wrong_character_appearance"
  | "wrong_location"
  | "wrong_palette"
  | "wrong_props"
  | "continuity_break"
  | "out_of_style"
  | "other";

export interface QcIssue {
  kind: IssueKind;
  description: string;
}

export interface QcShotResult {
  id: string;
  passed: boolean;
  issues?: QcIssue[];
}

export interface QcReport {
  film_id: string;
  checked_at: string;
  passed: boolean;
  shots: QcShotResult[];
}

/** IDs of shots that failed QC. */
export function failedShots(report: QcReport): string[] {
  return report.shots.filter((s) => !s.passed).map((s) => s.id);
}
