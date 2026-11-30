import type { Prisma } from '@prisma/client';
import {
  EXTRACT_STEP,
  type DocumentExtraction,
  type ExtractionResult,
} from './extraction.js';
import type { RunPlan } from './pipeline-runner.service.js';
import { CHECKS, ROPA_DEPENDENT_CHECKS } from './rule-set.js';

// What a correction's run starts from (Sprint 3 spec §10, US-21).
//
// A correction replaces only the RoPA entry, so the run re-reads only that
// and re-runs only the checks that depend on it (requesterVisible false in
// the rule set). It reuses, from the latest completed run:
// - the extraction of every requester document, which it starts with, so
//   the extract step makes one model call, for the corrected RoPA entry;
// - the current findings of the checks on the requester's documents, which
//   it leaves in place.
//
// When there is nothing whole to reuse (no completed run, a requester
// document it did not read, or a requester-only check with no current
// finding, e.g. after a run that failed), the run reads every document and
// runs every check, so a correction can still clear such a request (§3.2).
// Returns undefined for that full run.
export async function planCorrectionRun(
  tx: Prisma.TransactionClient,
  requestId: string,
): Promise<RunPlan | undefined> {
  const [previous, requesterDocuments, current] = await Promise.all([
    tx.pipelineRun.findFirst({
      where: { requestId, state: 'COMPLETED' },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: { stepResults: true },
    }),
    tx.document.findMany({
      where: { requestId, kind: { in: ['REQUEST_FORM', 'SUPPORTING'] } },
      select: { id: true },
    }),
    tx.finding.findMany({
      where: { requestId, supersededAt: null },
      select: { checkId: true },
    }),
  ]);
  if (!previous || requesterDocuments.length === 0) return undefined;

  const results = (previous.stepResults ?? {}) as Record<string, unknown>;
  const saved = results[EXTRACT_STEP] as Partial<ExtractionResult> | undefined;
  if (!saved || !Array.isArray(saved.documents)) return undefined;

  const byId = new Map<string, DocumentExtraction>(
    saved.documents
      .filter((doc) => doc && typeof doc.documentId === 'string')
      .map((doc) => [doc.documentId, doc]),
  );
  const reused = requesterDocuments.map((doc) => byId.get(doc.id));
  if (reused.some((doc) => doc === undefined)) return undefined;

  const reusedChecks = CHECKS.filter(
    (check) => !ROPA_DEPENDENT_CHECKS.includes(check.id),
  );
  const found = new Set(current.map((f) => f.checkId));
  if (!reusedChecks.every((check) => found.has(check.id))) return undefined;

  return {
    onlyChecks: ROPA_DEPENDENT_CHECKS,
    stepResults: {
      [EXTRACT_STEP]: {
        model: typeof saved.model === 'string' ? saved.model : 'none',
        instructionsVersion:
          typeof saved.instructionsVersion === 'string'
            ? saved.instructionsVersion
            : 'unknown',
        documents: reused as DocumentExtraction[],
      } satisfies ExtractionResult,
    },
  };
}
