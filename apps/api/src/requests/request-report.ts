import type { DecisionOutcome, Prisma } from '@prisma/client';
import {
  buildFullReport,
  type CheckReport,
  reduceReport,
  type ReducedReport,
} from '../pipeline/check-report.js';

// Which report each audience gets (Sprint 3 spec §3.6, §9.1). Callers have
// already scoped the request (AGENTS.md -> Access rules 5).

interface StoredDecision {
  outcome: DecisionOutcome;
  report: Prisma.JsonValue | null;
}

// The full report, for the officer and the provider. Once decided, the one
// stored with the decision, which nothing changes afterwards (§9.3); before
// that, the report as it stands. Null for a request with no pipeline run.
export async function fullReportOf(
  db: Prisma.TransactionClient,
  requestId: string,
  decision: StoredDecision | null,
): Promise<CheckReport | null> {
  if (decision) return storedReport(decision);
  return buildFullReport(db, requestId);
}

// The reduced report, for the requester: only from the report stored with
// a decision, so never before an outcome, and none for a request decided
// without a pipeline run.
export function reducedReportOf(
  decision: StoredDecision | null,
): ReducedReport | null {
  const report = decision && storedReport(decision);
  return report ? reduceReport(report, decision.outcome) : null;
}

function storedReport(decision: StoredDecision): CheckReport | null {
  const { report } = decision;
  return report && typeof report === 'object' && !Array.isArray(report)
    ? (report as unknown as CheckReport)
    : null;
}
