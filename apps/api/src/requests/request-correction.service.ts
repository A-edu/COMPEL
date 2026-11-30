import {
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
} from '@nestjs/common';
import type { Prisma, RequestStatus } from '@prisma/client';
import type { SessionUser } from '../auth/session-user.js';
import { DocumentStorage } from '../documents/document-storage.js';
import { planCorrectionRun } from '../pipeline/correction-plan.js';
import { PipelineRunner } from '../pipeline/pipeline-runner.service.js';
import { FLAG_SOURCE_PIPELINE } from '../pipeline/pipeline.constants.js';
import { ROPA_DEPENDENT_CHECKS } from '../pipeline/rule-set.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { ACTIVE_REASON, DECIDED, FLAGGED, isFlagged } from './flag-reasons.js';
import { RequestScope } from './request-scope.js';

export const PROVIDER_ONLY_CORRECTION =
  'Only the providing entity can correct its RoPA entry.';
export const CORRECTION_DECIDED =
  'This request has been decided, so its RoPA entry can no longer be corrected.';
export const CORRECTION_RUNNING =
  'The automated review is running. A correction can be submitted once it ends.';
export const CORRECTION_NOT_FLAGGED =
  'Only a request under review can be corrected.';
export const CORRECTION_NO_RUN =
  'This request was not checked by the automated review, so its RoPA entry cannot be corrected.';

// The provider's correction of its RoPA entry (Sprint 3 spec §10, US-21;
// §15 questions 4 and 5).
//
// - Only the providing entity's DPO (403 for the requester; RequestScope's
//   404 for anyone else, and RoleGuard's for an officer).
// - Only while the request is flagged and has no decision, never while a
//   run is in progress, and only on a request the pipeline has checked
//   (requests from before Sprint 3 are never run, §2.16).
// - As many times as that holds. The original RoPA entry and every earlier
//   correction stay on the request.
//
// The correction's document, its record, the status change and the queued
// run are written in one transaction, then the run is triggered in the
// background, as for a response (§4.3).
@Injectable()
export class RequestCorrectionService {
  private readonly logger = new Logger(RequestCorrectionService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly scope: RequestScope,
    private readonly documents: DocumentStorage,
    private readonly pipeline: PipelineRunner,
  ) {}

  async correct(
    user: SessionUser,
    id: string,
    ropaFile: Express.Multer.File,
  ): Promise<{ status: 'UNDER_AUTOMATED_REVIEW' }> {
    const request = await this.scope.findPartyOrThrow(user, id, {
      select: {
        id: true,
        requestingEntityId: true,
        providingEntityId: true,
        status: true,
        flagReasons: { where: ACTIVE_REASON, select: { id: true }, take: 1 },
        pipelineRuns: { select: { id: true }, take: 1 },
      },
    });
    if (this.scope.roleOf(request, user) !== 'PROVIDER') {
      throw new ForbiddenException(PROVIDER_ONLY_CORRECTION);
    }
    // Saves an upload that could never be recorded. The transaction below
    // still decides, since a decision or another correction may land in
    // between.
    refuseUnlessCorrectable(
      request.status,
      request.flagReasons.length,
      request.pipelineRuns.length > 0,
    );

    const stored = await this.documents.save(ropaFile);
    let runId: string;
    try {
      runId = await this.prisma.$transaction(async (tx) => {
        // Claims the request. An officer's decision claims it with the same
        // FLAGGED condition, so under a race Postgres makes the second
        // UPDATE wait for the first to commit, then re-checks and matches
        // nothing: exactly one of the two takes effect (§10).
        const { count } = await tx.dataSharingRequest.updateMany({
          where: this.scope.partyWhere(user, {
            id: request.id,
            providingEntityId: user.entityId,
            decision: null,
            pipelineRuns: { some: {} },
            ...FLAGGED,
          }),
          data: { status: 'UNDER_AUTOMATED_REVIEW' },
        });
        if (count !== 1) await this.refuseAsItNowStands(tx, request.id);

        const ropa = await tx.document.create({
          data: {
            requestId: request.id,
            kind: 'ROPA',
            ...stored,
            uploadedById: user.userId,
          },
        });
        await tx.correction.create({
          data: {
            requestId: request.id,
            documentId: ropa.id,
            submittedById: user.userId,
          },
        });
        const plan = await planCorrectionRun(tx, request.id);
        return this.pipeline.createRun(tx, request.id, 'CORRECTION', plan);
      });
    } catch (error) {
      await this.discard(stored.storageKey);
      throw error;
    }

    await this.pipeline.dispatch(runId);
    return { status: 'UNDER_AUTOMATED_REVIEW' };
  }

  // The refusal for a request the claim no longer matched: decided, or
  // running again, in the meantime.
  private async refuseAsItNowStands(
    tx: Prisma.TransactionClient,
    requestId: string,
  ): Promise<never> {
    const now = await tx.dataSharingRequest.findUniqueOrThrow({
      where: { id: requestId },
      select: {
        status: true,
        flagReasons: { where: ACTIVE_REASON, select: { id: true }, take: 1 },
      },
    });
    refuseUnlessCorrectable(now.status, now.flagReasons.length, true);
    throw new ConflictException(CORRECTION_NOT_FLAGGED);
  }

  // Removes the one file this correction stored. A failure here is logged
  // and must not hide the error that caused it.
  private async discard(storageKey: string): Promise<void> {
    try {
      await this.documents.remove(storageKey);
    } catch (error) {
      this.logger.error(`Could not remove ${storageKey}`, error);
    }
  }
}

// Whether a correction of the RoPA entry could clear any of the request's
// active flag reasons: a failed RoPA-dependent check, or a pipeline error
// (a correction's run supersedes it, §3.2). An objection, and checks on the
// requester's documents alone, are never re-run by a correction, so a
// request flagged only by those gains nothing from one. The provider's
// screen offers a correction only when this holds; the endpoint itself
// accepts any flagged, undecided request (§10).
export async function correctionCanHelp(
  db: Prisma.TransactionClient,
  requestId: string,
): Promise<boolean> {
  const helped = await db.flagReason.count({
    where: {
      requestId,
      ...ACTIVE_REASON,
      source: FLAG_SOURCE_PIPELINE,
      OR: [
        { findingId: null },
        { finding: { checkId: { in: [...ROPA_DEPENDENT_CHECKS] } } },
      ],
    },
  });
  return helped > 0;
}

function refuseUnlessCorrectable(
  status: RequestStatus,
  activeReasons: number,
  hadRun: boolean,
): void {
  if (DECIDED.includes(status)) throw new ConflictException(CORRECTION_DECIDED);
  if (status === 'UNDER_AUTOMATED_REVIEW') {
    throw new ConflictException(CORRECTION_RUNNING);
  }
  if (!isFlagged(status, activeReasons)) {
    throw new ConflictException(CORRECTION_NOT_FLAGGED);
  }
  if (!hadRun) throw new ConflictException(CORRECTION_NO_RUN);
}
