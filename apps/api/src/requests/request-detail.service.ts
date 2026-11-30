import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import type {
  DocumentKind,
  Position,
  Prisma,
  RequestStatus,
} from '@prisma/client';
import type { Readable } from 'node:stream';
import type { SessionUser } from '../auth/session-user.js';
import type { CheckReport, ReducedReport } from '../pipeline/check-report.js';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  STORAGE_SERVICE,
  type StorageService,
} from '../storage/storage.interface.js';
import { ACTIVE_REASON, DECIDED, isFlagged } from './flag-reasons.js';
import { RequestScope, type RequestRole } from './request-scope.js';
import { correctionCanHelp } from './request-correction.service.js';
import { extractionOf, type ExtractionView } from './request-extraction.js';
import { fullReportOf, reducedReportOf } from './request-report.js';
import { requesterStatus, type RequesterStatus } from './requester-status.js';

export const DOCUMENT_NOT_FOUND = 'Document not found.';

// Documents both parties see. ROPA belongs to the provider's response and
// is never listed here (AGENTS.md -> Access rules 3).
export const SHARED_KINDS: DocumentKind[] = ['REQUEST_FORM', 'SUPPORTING'];

export interface RequestDocumentView {
  id: string;
  kind: DocumentKind;
  originalName: string;
  sizeBytes: number;
  createdAt: Date;
}

export interface RopaDocumentView {
  id: string;
  originalName: string;
  sizeBytes: number;
  createdAt: Date;
}

// A corrected RoPA entry (Sprint 3 spec §10): when it was submitted, and its
// document.
export interface CorrectionView {
  createdAt: Date;
  document: RopaDocumentView;
}

// `ropaDocument` is always the original entry. `corrections` lists every
// correction, oldest first; the last is the entry the latest run read.
export interface ProviderResponseView {
  ropaDocument: RopaDocumentView;
  position: Position;
  objectionReason: string | null;
  createdAt: Date;
  corrections: CorrectionView[];
}

const ropaDocumentSelect = {
  id: true,
  originalName: true,
  sizeBytes: true,
  createdAt: true,
} as const;

// The provider's response with its corrections, for the provider and the
// officer only (AGENTS.md -> Access rules 3).
export async function loadProviderResponse(
  db: Prisma.TransactionClient,
  requestId: string,
): Promise<ProviderResponseView | null> {
  const [response, corrections] = await Promise.all([
    db.providerResponse.findUnique({
      where: { requestId },
      select: {
        position: true,
        objectionReason: true,
        createdAt: true,
        ropaDocument: { select: ropaDocumentSelect },
      },
    }),
    db.correction.findMany({
      where: { requestId },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: { createdAt: true, document: { select: ropaDocumentSelect } },
    }),
  ]);
  return response ? { ...response, corrections } : null;
}

// §4 detail. `providerResponse` and `flagged` are present only for the
// provider; for the requester the keys do not exist at all (§2.2, Sprint 2
// spec §3.1). `underReview` is present only for the requester, on a request
// the pipeline did not auto-clear and nobody has decided yet (Sprint 3 spec
// §2.7, §3.1); it says nothing about why.
//
// `report` (Sprint 3 spec §3.6, §9.1): for the provider, always present, the
// full report or null when the request has had no pipeline run; for the
// requester, present only once the request has an outcome and had a run,
// and then only the reduced report.
//
// `extraction` (§9.2, §12): the provider's only, always present, null when
// the request has had no pipeline run. The requester never has the key.
//
// `correctable` (§10): the provider's only, present while the request is
// flagged and a correction could clear one of its reasons
// (correctionCanHelp()).
export interface RequestDetail {
  id: string;
  reference: string;
  title: string;
  status: RequestStatus;
  createdAt: Date;
  requestingEntity: { id: string; name: string };
  providingEntity: { id: string; name: string };
  myRole: RequestRole;
  documents: RequestDocumentView[];
  providerResponse?: ProviderResponseView | null;
  flagged?: true;
  underReview?: true;
  report?: CheckReport | ReducedReport | null;
  extraction?: ExtractionView | null;
  // The provider's only: present while the request is flagged and a
  // correction of the RoPA entry could clear one of its reasons (§10).
  correctable?: true;
}

export interface DocumentDownload {
  stream: Readable;
  originalName: string;
  mimeType: string;
  sizeBytes: number;
}

const entitySelect = { select: { id: true, name: true } } as const;

@Injectable()
export class RequestDetailService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly scope: RequestScope,
    @Inject(STORAGE_SERVICE) private readonly storage: StorageService,
  ) {}

  async getDetail(user: SessionUser, id: string): Promise<RequestDetail> {
    const request = await this.scope.findPartyOrThrow(user, id, {
      select: {
        id: true,
        reference: true,
        title: true,
        status: true,
        createdAt: true,
        requestingEntityId: true,
        providingEntityId: true,
        requestingEntity: entitySelect,
        providingEntity: entitySelect,
        documents: {
          where: { kind: { in: SHARED_KINDS } },
          orderBy: [{ kind: 'asc' }, { createdAt: 'asc' }],
          select: {
            id: true,
            kind: true,
            originalName: true,
            sizeBytes: true,
            createdAt: true,
          },
        },
      },
    });
    const myRole = this.scope.roleOf(request, user);

    const detail: RequestDetail = {
      id: request.id,
      reference: request.reference,
      title: request.title,
      status: request.status,
      createdAt: request.createdAt,
      requestingEntity: request.requestingEntity,
      providingEntity: request.providingEntity,
      myRole,
      documents: request.documents,
    };
    // The response and the flag are loaded only for the provider, so the
    // requester's detail cannot carry them by accident.
    if (myRole === 'PROVIDER') {
      detail.providerResponse = await this.providerResponse(request.id);
      const reasons = await this.prisma.flagReason.count({
        where: { requestId: request.id, ...ACTIVE_REASON },
      });
      if (isFlagged(request.status, reasons)) {
        detail.flagged = true;
        if (await correctionCanHelp(this.prisma, request.id)) {
          detail.correctable = true;
        }
      }
      detail.report = await fullReportOf(
        this.prisma,
        request.id,
        await this.decisionOf(request.id),
      );
      detail.extraction = await extractionOf(this.prisma, request.id);
    } else {
      const seen = await requesterStatusOf(
        this.prisma,
        request.id,
        request.status,
      );
      detail.status = seen.status;
      if (seen.underReview) detail.underReview = true;
      // Never loaded before an outcome, so the requester's detail cannot
      // carry any of the report by accident.
      if (DECIDED.includes(request.status)) {
        const report = reducedReportOf(await this.decisionOf(request.id));
        if (report) detail.report = report;
      }
    }
    return detail;
  }

  // A document of a request the caller is a party to. A RoPA document is
  // the provider's alone; for the requester it does not exist.
  async openDocument(
    user: SessionUser,
    id: string,
    documentId: string,
  ): Promise<DocumentDownload> {
    const request = await this.scope.findPartyOrThrow(user, id, {
      select: { id: true, requestingEntityId: true, providingEntityId: true },
    });
    const myRole = this.scope.roleOf(request, user);
    const kinds: DocumentKind[] =
      myRole === 'PROVIDER' ? [...SHARED_KINDS, 'ROPA'] : SHARED_KINDS;

    const document = await this.prisma.document.findFirst({
      where: { id: documentId, requestId: request.id, kind: { in: kinds } },
      select: {
        storageKey: true,
        originalName: true,
        mimeType: true,
        sizeBytes: true,
      },
    });
    if (!document) throw new NotFoundException(DOCUMENT_NOT_FOUND);

    return {
      stream: await this.storage.get(document.storageKey),
      originalName: document.originalName,
      mimeType: document.mimeType,
      sizeBytes: document.sizeBytes,
    };
  }

  // The outcome and stored report of a decision, never its justification or
  // officer, which are for officers alone.
  private decisionOf(requestId: string) {
    return this.prisma.decision.findUnique({
      where: { requestId },
      select: { outcome: true, report: true },
    });
  }

  private providerResponse(
    requestId: string,
  ): Promise<ProviderResponseView | null> {
    return loadProviderResponse(this.prisma, requestId);
  }
}

// The status the requester is told (requester-status.ts): "Under review"
// for a request the pipeline did not auto-clear, including while a
// correction runs again. A request flagged before Sprint 3 has no run and
// keeps showing "Responded" (§5.7). The requester gets only this, never the
// reasons.
async function requesterStatusOf(
  prisma: PrismaService,
  requestId: string,
  status: RequestStatus,
): Promise<RequesterStatus> {
  const [reasons, runs] = await Promise.all([
    prisma.flagReason.count({ where: { requestId, ...ACTIVE_REASON } }),
    prisma.pipelineRun.findMany({
      where: { requestId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: { trigger: true },
    }),
  ]);
  return requesterStatus(status, reasons, runs);
}
