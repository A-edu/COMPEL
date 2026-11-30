import type { CheckReport, FindingEvidence } from "@/lib/report";
import { ResultLabel } from "./check-report";
import { DossierSection } from "./dossier-section";
import { Quote } from "./extracted-fields";

// Purpose compatibility laid out for the officer (Sprint 3 spec §7.3, §9.2):
// the request purpose (F-R1) beside the collection purpose (F-P2) and the
// collection legal basis (F-P3), each with the text it came from, built
// from the current PC-01 finding's evidence. If the evidence does not cover
// all three, the finding's explanation, which sets them side by side as
// text, is shown instead. Never for the requester (§3.6).

const CHECK_ID = "PC-01";

const SIDES = [
  { field: "F-R1", label: "Request purpose" },
  { field: "F-P2", label: "Collection purpose" },
  { field: "F-P3", label: "Collection legal basis" },
] as const;

export function PurposeComparisonSection({ report }: { report: CheckReport }) {
  const finding = report.findings.find(
    (f) => f.checkId === CHECK_ID && !f.superseded,
  );
  if (!finding) return null;

  const evidence = Array.isArray(finding.evidence) ? finding.evidence : [];
  const of = (field: string) => evidence.filter((e) => e?.field === field);
  const complete = SIDES.every(({ field }) => of(field).length > 0);

  return (
    <DossierSection
      title="Purpose comparison"
      meta={<ResultLabel result={finding.result} muted={false} />}
    >
      {complete ? (
        <div className="grid gap-4 md:grid-cols-2 md:gap-6">
          <Side label={SIDES[0].label} entries={of(SIDES[0].field)} />
          <div className="flex flex-col gap-4 border-t border-hairline pt-4 md:border-t-0 md:border-l md:pt-0 md:pl-6">
            <Side label={SIDES[1].label} entries={of(SIDES[1].field)} />
            <Side label={SIDES[2].label} entries={of(SIDES[2].field)} />
          </div>
        </div>
      ) : (
        <p className="max-w-[70ch] text-sm break-words whitespace-pre-line text-ink-2">
          {finding.explanation}
        </p>
      )}
      <p className="text-[13px] text-muted-foreground">{finding.citation}</p>
    </DossierSection>
  );
}

function Side({
  label,
  entries,
}: {
  label: string;
  entries: FindingEvidence[];
}) {
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <h3 className="text-xs font-medium text-muted-foreground">{label}</h3>
      <ul className="flex flex-col gap-3">
        {entries.map((entry, index) => (
          <li
            key={`${entry.documentId}-${index}`}
            className="flex flex-col gap-1"
          >
            <span className="text-[13px] break-all text-muted-foreground">
              {entry.documentName}
            </span>
            {entry.state === "found" && (entry.quote || entry.value) ? (
              <Quote text={entry.quote || entry.value || ""} />
            ) : (
              <p className="text-sm text-ink-2">
                {entry.state === "ambiguous"
                  ? "Could not be read reliably."
                  : "Not stated."}
              </p>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
