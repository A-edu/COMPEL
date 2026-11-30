import { formatDateTime } from "@/lib/format";
import {
  type CheckReport,
  type FindingResult,
  passes,
  type ReducedReport,
  RESULT_LABEL,
} from "@/lib/report";
import { cn } from "@/lib/utils";
import { DossierSection } from "./dossier-section";
import { StatusGlyph } from "./status-badge";

// The check report (Sprint 3 spec §3.6, §9.1): every check, its result and
// its clause. Rendered as a section of a dossier surface. Only shown for a
// request that went through the pipeline; the caller renders nothing when
// the API sends no report.

interface Row {
  key: string;
  checkId: string;
  checkName: string;
  result: FindingResult;
  citation: string;
  ruleSetVersion: string;
  explanation: string;
  supersededAt?: string | null;
}

// The full report, for the officer and the provider: the summary of why the
// request was not auto-cleared, the current findings, then superseded ones
// as history that no longer counts.
export function CheckReportSection({ report }: { report: CheckReport }) {
  const version = report.run.ruleSetVersion;
  const current = report.findings.filter((f) => !f.superseded);
  const superseded = report.findings.filter((f) => f.superseded);
  const rowOf = (f: CheckReport["findings"][number], index: number): Row => ({
    key: `${f.checkId}-${f.createdAt}-${index}`,
    ...f,
  });

  return (
    <DossierSection title="Check report" meta={`Rule set ${version}`}>
      {report.summary && (
        <p className="rounded-lg bg-sunken px-4 py-3 text-[15px] leading-6 text-ink-2">
          {report.summary}
        </p>
      )}
      <FindingList rows={current.map(rowOf)} version={version} />
      {superseded.length > 0 && (
        <div className="flex flex-col gap-2 border-t border-hairline pt-4">
          <h3 className="text-xs font-medium text-muted-foreground">
            Superseded: replaced by a later run, no longer counts
          </h3>
          <FindingList
            rows={superseded.map(rowOf)}
            version={version}
            superseded
          />
        </div>
      )}
    </DossierSection>
  );
}

// The requester's reduced report, once there is an outcome: the checks on
// its own documents only.
export function ReducedReportSection({ report }: { report: ReducedReport }) {
  const versions = [...new Set(report.findings.map((f) => f.ruleSetVersion))];
  return (
    <DossierSection
      title="Check report"
      meta={versions.length === 1 ? `Rule set ${versions[0]}` : undefined}
    >
      <p className="max-w-[60ch] text-sm text-muted-foreground">
        The checks made on the documents you submitted.
      </p>
      <FindingList
        rows={report.findings.map((f) => ({ key: f.checkId, ...f }))}
        version={versions.length === 1 ? versions[0] : undefined}
      />
    </DossierSection>
  );
}

function FindingList({
  rows,
  version,
  superseded = false,
}: {
  rows: Row[];
  // The version shared by the report; a finding that used another says so.
  version?: string;
  superseded?: boolean;
}) {
  return (
    <ul className="flex flex-col divide-y divide-hairline">
      {rows.map((row) => (
        <li
          key={row.key}
          className={cn(
            "flex flex-col gap-1 py-3 first:pt-0 last:pb-0",
            superseded && "text-muted-foreground",
          )}
        >
          <div className="flex items-baseline justify-between gap-4">
            <span className="flex min-w-0 items-baseline gap-2">
              <span className="font-mono text-xs text-muted-foreground">
                {row.checkId}
              </span>
              <span
                className={cn(
                  "text-sm font-medium",
                  superseded && "line-through decoration-1",
                )}
              >
                {row.checkName}
              </span>
            </span>
            <ResultLabel result={row.result} muted={superseded} />
          </div>
          {row.explanation && (
            <p
              className={cn(
                "max-w-[70ch] text-sm break-words",
                superseded ? "text-muted-foreground" : "text-ink-2",
              )}
            >
              {row.explanation}
            </p>
          )}
          <p className="text-[13px] text-muted-foreground">
            {row.citation}
            {version !== undefined && row.ruleSetVersion !== version && (
              <> · Rule set {row.ruleSetVersion}</>
            )}
            {row.supersededAt && (
              <>
                {" "}
                · Superseded{" "}
                <time dateTime={row.supersededAt} className="tabular-nums">
                  {formatDateTime(row.supersededAt)}
                </time>
              </>
            )}
          </p>
        </li>
      ))}
    </ul>
  );
}

// The result with its glyph: green for passing, red for anything that
// needs an officer. A superseded result is shown without colour.
export function ResultLabel({
  result,
  muted,
}: {
  result: FindingResult;
  muted: boolean;
}) {
  const ok = passes(result);
  return (
    <span className="flex shrink-0 items-center gap-1.5 text-[13px] font-medium">
      {!muted && <StatusGlyph variant={ok ? "approved" : "flagged"} />}
      {RESULT_LABEL[result]}
    </span>
  );
}
