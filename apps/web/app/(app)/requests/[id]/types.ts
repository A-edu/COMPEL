import type { RequestStatus } from "@/components/app/status-badge";
import type { CheckReport, Extraction, ReducedReport } from "@/lib/report";

// GET /api/requests/:id (spec §4). Dates arrive as ISO strings.

export interface RequestDocument {
  id: string;
  kind: "REQUEST_FORM" | "SUPPORTING";
  originalName: string;
  sizeBytes: number;
  createdAt: string;
}

export type Position = "ENDORSED" | "OBJECTED";

export interface ProviderResponse {
  ropaDocument: {
    id: string;
    originalName: string;
    sizeBytes: number;
    createdAt: string;
  };
  position: Position;
  objectionReason: string | null;
  createdAt: string;
  // Every corrected RoPA entry, oldest first (Sprint 3 spec §10).
  // `ropaDocument` stays the original.
  corrections: {
    createdAt: string;
    document: {
      id: string;
      originalName: string;
      sizeBytes: number;
      createdAt: string;
    };
  }[];
}

export interface RequestDetail {
  id: string;
  reference: string;
  title: string;
  status: RequestStatus;
  createdAt: string;
  requestingEntity: { id: string; name: string };
  providingEntity: { id: string; name: string };
  myRole: "REQUESTER" | "PROVIDER";
  documents: RequestDocument[];
  // Present only for the provider: null until they respond.
  providerResponse?: ProviderResponse | null;
  // Present only for the provider, while the request is flagged.
  flagged?: true;
  // Present only for the requester, while a request the pipeline did not
  // auto-clear waits for an officer (Sprint 3 spec §2.7).
  underReview?: true;
  // Sprint 3 spec §3.6, §9.1. The provider: always present, its full report
  // or null when the request had no pipeline run. The requester: present
  // only once the request has an outcome and had a run, and then reduced.
  report?: CheckReport | ReducedReport | null;
  // Present only for the provider: the latest run's extracted fields, or
  // null when the request had no pipeline run (§9.2, §12).
  extraction?: Extraction | null;
  // Present only for the provider, while the request is flagged and a
  // correction of the RoPA entry could clear one of its reasons (§10).
  correctable?: true;
}
