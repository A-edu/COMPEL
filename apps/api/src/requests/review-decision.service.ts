import { ConflictException, Injectable } from '@nestjs/common';
import { Prisma, type DecisionOutcome } from '@prisma/client';
import type { SessionUser } from '../auth/session-user.js';
import { buildFullReport } from '../pipeline/check-report.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type { RecordDecisionDto } from './dto/record-decision.dto.js';
import { ACTIVE_REASON, DECIDED, FLAGGED, isFlagged } from './flag-reasons.js';
import { RequestScope } from './request-scope.js';

export const ALREADY_DECIDED = 'This request has already been decided.';
export const NOT_FLAGGED = 'Only a flagged request can be decided.';
// The provider corrected its RoPA entry first (Sprint 3 spec §10): the
// request is being checked again, and the decision was not recorded.
export const CORRECTED_FIRST =
  'The provider corrected its RoPA entry, so the request is under automated review again. Your decision was not recorded.';

@Injectable()
export class ReviewDecisionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly scope: RequestScope,
  ) {}

  // An officer's final decision (Sprint 2 spec §8.1). Nothing here looks at
  // where a flag reason came from, so any source can lead to a decision.
  async decide(
    user: SessionUser,
    id: string,
    dto: RecordDecisionDto,
  ): Promise<{ status: DecisionOutcome }> {
    const request = await this.scope.findForOfficerOrThrow(id, {
      select: {
        id: true,
        status: true,
        flagReasons: { where: ACTIVE_REASON, select: { id: true }, take: 1 },
        pipelineRuns: {
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          take: 1,
          select: { trigger: true },
        },
      },
    });
    if (DECIDED.includes(request.status)) {
      throw new ConflictException(ALREADY_DECIDED);
    }
    if (
      request.status === 'UNDER_AUTOMATED_REVIEW' &&
      request.pipelineRuns[0]?.trigger === 'CORRECTION'
    ) {
      throw new ConflictException(CORRECTED_FIRST);
    }
    if (!isFlagged(request.status, request.flagReasons.length)) {
      throw new ConflictException(NOT_FLAGGED);
    }

    try {
      await this.prisma.$transaction(async (tx) => {
        // A request found flagged above that no longer matches was decided,
        // or corrected by the provider, in between. The correction claims
        // the request with the same condition, so only one of the two takes
        // effect (Sprint 3 spec §10).
        const { count } = await tx.dataSharingRequest.updateMany({
          where: this.scope.officerWhere({ id: request.id, ...FLAGGED }),
          data: { status: dto.outcome },
        });
        if (count !== 1) {
          const now = await tx.dataSharingRequest.findUniqueOrThrow({
            where: { id: request.id },
            select: { status: true },
          });
          throw new ConflictException(
            now.status === 'UNDER_AUTOMATED_REVIEW'
              ? CORRECTED_FIRST
              : ALREADY_DECIDED,
          );
        }

        // The full check report as it stands now is stored with the
        // decision (Sprint 3 spec §9.3); none for a request with no run.
        const report = await buildFullReport(tx, request.id, dto.outcome);
        await tx.decision.create({
          data: {
            requestId: request.id,
            outcome: dto.outcome,
            madeBy: 'OFFICER',
            justification: dto.justification,
            decidedById: user.userId,
            report: report
              ? (report as unknown as Prisma.InputJsonValue)
              : Prisma.DbNull,
          },
        });
      });
    } catch (error) {
      // Decision.requestId is unique: this is what settles two officers
      // deciding at the same moment, and it rolls back the loser's status.
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException(ALREADY_DECIDED);
      }
      throw error;
    }

    return { status: dto.outcome };
  }
}
