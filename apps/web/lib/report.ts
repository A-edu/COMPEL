// The check report as the API sends it (Sprint 3 spec §3.6, §9.1;
// apps/api/src/pipeline/check-report.ts). Dates arrive as ISO strings.

export type FindingResult =
  | "PASSED"
  | "FAILED"
  | "NOT_FOUND"
  | "AMBIGUOUS"
  | "INCONSISTENT"
  | "COMPATIBLE"
  | "INCOMPATIBLE"
  | "INDETERMINATE";

export type DocumentKind = "REQUEST_FORM" | "SUPPORTING" | "ROPA";

// What a finding rests on: one document's reading of one field.
export interface FindingEvidence {
  documentId: string;
  documentName: string;
  documentKind: DocumentKind;
  field: string;
  state: "found" | "not_found" | "ambiguous";
  value?: string;
  quote?: string;
}

// The full report, for the officer and the provider.
export interface ReportFinding {
  checkId: string;
  checkName: string;
  result: FindingResult;
  citation: string;
  ruleSetVersion: string;
  requesterVisible: boolean;
  explanation: string;
  evidence: FindingEvidence[];
  superseded: boolean;
  supersededAt: string | null;
  createdAt: string;
}

export interface CheckReport {
  run: {
    id: string;
    trigger: "RESPONSE" | "CORRECTION";
    ruleSetVersion: string;
    models: { step: string; model: string }[];
    endedAt: string | null;
  };
  outcome: "APPROVED" | "REJECTED" | "FLAGGED";
  // Current findings in rule-set order, then superseded ones, newest first.
  findings: ReportFinding[];
  // Why the request was not auto-cleared; null when it was.
  summary: string | null;
  generatedAt: string;
}

// The requester's reduced report, once the request has an outcome.
export interface ReducedReportFinding {
  checkId: string;
  checkName: string;
  result: FindingResult;
  citation: string;
  ruleSetVersion: string;
  explanation: string;
}

export interface ReducedReport {
  outcome: "APPROVED" | "REJECTED";
  findings: ReducedReportFinding[];
}

export const RESULT_LABEL: Record<FindingResult, string> = {
  PASSED: "Passed",
  FAILED: "Failed",
  NOT_FOUND: "Not found",
  AMBIGUOUS: "Ambiguous",
  INCONSISTENT: "Inconsistent",
  COMPATIBLE: "Compatible",
  INCOMPATIBLE: "Incompatible",
  INDETERMINATE: "Indeterminate",
};

// The results that count as passing under the outcome rule (§2.4).
export function passes(result: FindingResult): boolean {
  return result === "PASSED" || result === "COMPATIBLE";
}
