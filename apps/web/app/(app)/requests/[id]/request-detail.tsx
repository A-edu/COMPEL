import Link from "next/link";
import { CaseHeader } from "@/components/app/case-header";
import { CaseLayout } from "@/components/app/case-layout";
import {
  CheckReportSection,
  ReducedReportSection,
} from "@/components/app/check-report";
import { DossierSection } from "@/components/app/dossier-section";
import { ExtractedFieldsSection } from "@/components/app/extracted-fields";
import { PurposeComparisonSection } from "@/components/app/purpose-comparison";
import { EntityPair } from "@/components/app/entity-pair";
import { FileRow } from "@/components/app/file-row";
import {
  RecordTimeline,
  type RecordEvent,
} from "@/components/app/record-timeline";
import { StatusGlyph } from "@/components/app/status-badge";
import { surface, surfaceFlush } from "@/components/app/surface";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import type { CheckReport, ReducedReport } from "@/lib/report";
import { partyVariant } from "@/lib/status";
import { cn } from "@/lib/utils";
import { CorrectionForm } from "./correction-form";
import { ResponseForm } from "./response-form";
import { ResponseSummary } from "./response-summary";
import type { RequestDetail } from "./types";

const PANEL_TITLE = "text-[17px] leading-6 font-semibold tracking-[-0.01em]";

// A request as one of its parties sees it (§10; Sprint 2 spec §3.1,
// docs/design/sprint-2.md). The left column is what both parties share; the
// right is the provider's response or, once decided, the requester's outcome.
//
// The requester's detail carries no response, position, RoPA entry or flag
// (AGENTS.md -> Access rules 3), and nothing here reads them for the
// requester: everything provider-only sits behind `isProvider`.
export function RequestDetailView({
  request,
  onResponded,
}: {
  request: RequestDetail;
  onResponded: () => void;
}) {
  const isProvider = request.myRole === "PROVIDER";
  // The API sends the provider its full report and the requester, once
  // there is an outcome, the reduced one; the role says which.
  const fullReport = isProvider
    ? ((request.report as CheckReport | null | undefined) ?? null)
    : null;
  const reducedReport = isProvider
    ? null
    : ((request.report as ReducedReport | undefined) ?? null);
  // An approval of a request that went through the pipeline may be the
  // system's or an officer's; the parties are not told which (§3.1).
  const hadRun = request.report != null;
  const extraction = isProvider ? (request.extraction ?? null) : null;

  return (
    <div className="flex flex-col gap-8">
      <CaseHeader
        back={{
          href: isProvider ? "/requests?tab=received" : "/requests",
          label: "Requests",
        }}
        title={request.title}
        reference={request.reference}
        status={partyVariant(
          request.status,
          isProvider ? request.flagged : request.underReview,
        )}
      />
      <CaseLayout
        aside={
          isProvider ? (
            <ProviderPanel
              request={request}
              hadRun={hadRun}
              onResponded={onResponded}
            />
          ) : (
            <Outcome status={request.status} hadRun={hadRun} />
          )
        }
      >
        <Card className={surfaceFlush}>
          <DossierSection>
            <EntityPair
              parties={[
                isProvider
                  ? { label: "From", name: request.requestingEntity.name }
                  : { label: "To", name: request.providingEntity.name },
              ]}
            />
          </DossierSection>
          <DossierSection
            title={isProvider ? "Documents" : "Documents you submitted"}
          >
            <ul className="flex flex-col gap-2">
              {request.documents.map((document) => (
                <li key={document.id}>
                  <FileRow requestId={request.id} document={document} />
                </li>
              ))}
            </ul>
          </DossierSection>
          {fullReport && <PurposeComparisonSection report={fullReport} />}
          {fullReport && <CheckReportSection report={fullReport} />}
          {extraction && <ExtractedFieldsSection extraction={extraction} />}
          {reducedReport && <ReducedReportSection report={reducedReport} />}
          <DossierSection title="Record">
            <RecordTimeline
              events={
                isProvider
                  ? providerRecord(request, hadRun)
                  : requesterRecord(request, hadRun)
              }
            />
          </DossierSection>
        </Card>
      </CaseLayout>
    </div>
  );
}

// Only events the party's own data proves. Where the API proves an event but
// not when, it has no time (docs/design/sprint-2.md -> Provider and requester
// screens: Record).
function outcomeEvent(
  status: RequestDetail["status"],
  hadRun: boolean,
): RecordEvent | null {
  if (status === "APPROVED") {
    return {
      key: "outcome",
      title: hadRun ? "Approved" : "Approved by a compliance officer",
      tone: "approved",
    };
  }
  if (status === "REJECTED") {
    return {
      key: "outcome",
      title: "Rejected by a compliance officer",
      tone: "alert",
    };
  }
  return null;
}

function requesterRecord(
  request: RequestDetail,
  hadRun: boolean,
): RecordEvent[] {
  const events: RecordEvent[] = [
    {
      key: "submitted",
      title: "You submitted the request",
      time: request.createdAt,
    },
  ];
  // Only while the status says so: once decided, the status no longer proves
  // a response (Sprint 2 spec §3.3).
  if (request.status === "PROVIDER_RESPONDED") {
    events.push({
      key: "responded",
      title: `${request.providingEntity.name} responded`,
      tone: "approved",
    });
  }
  const outcome = outcomeEvent(request.status, hadRun);
  if (outcome) events.push(outcome);
  return events;
}

function providerRecord(
  request: RequestDetail,
  hadRun: boolean,
): RecordEvent[] {
  const events: RecordEvent[] = [
    {
      key: "received",
      title: `Received from ${request.requestingEntity.name}`,
      time: request.createdAt,
    },
  ];
  if (request.providerResponse) {
    events.push({
      key: "responded",
      title: "You responded",
      time: request.providerResponse.createdAt,
      tone: "approved",
    });
    for (const [index, c] of request.providerResponse.corrections.entries()) {
      events.push({
        key: `correction-${index}`,
        title: "You corrected the RoPA entry",
        time: c.createdAt,
      });
    }
  }
  if (request.flagged) {
    events.push({ key: "review", title: "Sent for review", tone: "pending" });
  }
  const outcome = outcomeEvent(request.status, hadRun);
  if (outcome) events.push(outcome);
  return events;
}

// The provider's side: the response form before a response, then the
// response read-only, beneath the review strip while it is under review.
function ProviderPanel({
  request,
  hadRun,
  onResponded,
}: {
  request: RequestDetail;
  // The request went through the pipeline, so its RoPA entry can be
  // corrected while it is under review (§10).
  hadRun: boolean;
  onResponded: () => void;
}) {
  if (
    request.providerResponse === null &&
    request.status === "AWAITING_PROVIDER_RESPONSE"
  ) {
    return <ResponseForm requestId={request.id} onSubmitted={onResponded} />;
  }
  if (!request.providerResponse) return null;

  const canCorrect = Boolean(request.flagged) && hadRun;
  const rerunning =
    request.status === "UNDER_AUTOMATED_REVIEW" &&
    request.providerResponse.corrections.length > 0;

  return (
    <>
      {rerunning && (
        <Card className={cn(surface, "gap-1 px-5 py-4")}>
          <p className="flex items-center gap-2 text-sm font-medium">
            <StatusGlyph variant="automatedReview" />
            Your correction is being checked.
          </p>
          <p className="pl-[21px] text-[13px] text-muted-foreground">
            The checks that depend on the RoPA entry are running again.
          </p>
        </Card>
      )}
      {request.flagged && (
        <Card className={cn(surface, "gap-1 px-5 py-4")}>
          <p className="flex items-center gap-2 text-sm font-medium">
            <StatusGlyph variant="underReview" />A compliance officer is
            reviewing this request.
          </p>
          {/* TODO(§10): lead with "You'll be emailed the outcome at your data
              office address." once the outcome emails exist. */}
          <p className="pl-[21px] text-[13px] text-muted-foreground">
            {canCorrect
              ? "Nothing else is needed from you, unless your RoPA entry needs correcting."
              : "Nothing else is needed from you."}
          </p>
        </Card>
      )}
      <Card className={cn(surface, "gap-4 px-6 py-5")}>
        <h2 className={PANEL_TITLE}>Your response</h2>
        <ResponseSummary
          requestId={request.id}
          response={request.providerResponse}
        />
      </Card>
      {canCorrect && (
        <CorrectionForm requestId={request.id} onSubmitted={onResponded} />
      )}
    </>
  );
}

// The requester's outcome once decided. The party API sends no decision
// date, so there is none here. Who approved a request that went through the
// pipeline is not the requester's to know (§3.1); only an officer rejects.
function Outcome({
  status,
  hadRun,
}: {
  status: RequestDetail["status"];
  hadRun: boolean;
}) {
  if (status !== "APPROVED" && status !== "REJECTED") return null;
  const approved = status === "APPROVED";

  return (
    <Card className={cn(surface, "gap-3 px-6 py-5")}>
      <h2 className="text-xs font-medium text-muted-foreground">Outcome</h2>
      <p className="flex items-center gap-2 text-[22px] leading-7 font-semibold tracking-[-0.01em]">
        <StatusGlyph
          variant={approved ? "approved" : "rejected"}
          className="size-4"
        />
        {approved ? "Approved" : "Rejected"}
      </p>
      <p className="text-sm">
        {approved && hadRun
          ? "This request was approved."
          : `A compliance officer ${approved ? "approved" : "rejected"} this request.`}
      </p>
      {!approved && (
        <>
          <p className="text-sm text-muted-foreground">
            This decision is final. To pursue the same data, submit a new
            request.
          </p>
          <Button asChild variant="outline" className="mt-1 w-fit">
            <Link href="/requests/new">New request</Link>
          </Button>
        </>
      )}
    </Card>
  );
}
