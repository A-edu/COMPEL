import { Badge } from "@/components/ui/badge";
import { formatDateTime } from "@/lib/format";
import type {
  DocumentExtraction,
  DocumentKind,
  ExtractedField,
  Extraction,
} from "@/lib/report";
import { cn } from "@/lib/utils";
import { DossierSection } from "./dossier-section";

// The extracted fields (Sprint 3 spec §3.3, §9.2): what the latest run read
// from each document, each found value with the exact text it came from.
// A field that was not found or is ambiguous is marked as such, never left
// blank or shown as found. Officer and provider only.

export const DOCUMENT_KIND_LABEL: Record<DocumentKind, string> = {
  REQUEST_FORM: "Request form",
  SUPPORTING: "Supporting document",
  ROPA: "RoPA entry",
};

export function ExtractedFieldsSection({
  extraction,
}: {
  extraction: Extraction;
}) {
  return (
    <DossierSection
      title="Extracted fields"
      meta={
        <>
          <span className="font-mono text-xs">{extraction.model}</span> ·
          instructions{" "}
          <span className="font-mono text-xs">
            {extraction.instructionsVersion}
          </span>
        </>
      }
    >
      <div className="flex flex-col divide-y divide-hairline">
        {extraction.documents.map((doc) => (
          <DocumentFields key={doc.documentId} document={doc} />
        ))}
      </div>
    </DossierSection>
  );
}

function DocumentFields({ document }: { document: DocumentExtraction }) {
  return (
    <section className="flex flex-col gap-3 py-4 first:pt-0 last:pb-0">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h3 className="min-w-0 text-sm font-medium break-all">
          {document.documentName}
        </h3>
        <span className="text-[13px] text-muted-foreground tabular-nums">
          {DOCUMENT_KIND_LABEL[document.kind]}
          {document.extractedAt && (
            <>
              {" "}
              · Read{" "}
              <time dateTime={document.extractedAt}>
                {formatDateTime(document.extractedAt)}
              </time>
            </>
          )}
        </span>
      </div>
      <dl className="flex flex-col gap-4">
        {document.fields.map((field) => (
          <FieldRow key={field.fieldId} field={field} />
        ))}
      </dl>
    </section>
  );
}

function FieldRow({ field }: { field: ExtractedField }) {
  return (
    <div className="grid gap-1.5 sm:grid-cols-[168px_minmax(0,1fr)] sm:gap-4">
      <dt className="flex flex-col text-[13px]">
        <span className="font-medium">{field.name}</span>
        <span className="font-mono text-xs text-muted-foreground">
          {field.fieldId}
        </span>
      </dt>
      <dd className="flex min-w-0 flex-col gap-1.5">
        {field.state === "found" ? (
          <FoundValue field={field} />
        ) : field.state === "ambiguous" ? (
          <>
            <StateBadge>Ambiguous</StateBadge>
            <p className="text-sm text-ink-2">
              {field.note ?? "The field could not be read reliably."}
            </p>
          </>
        ) : (
          <>
            <StateBadge>Not found</StateBadge>
            <p className="text-sm text-muted-foreground">
              The document does not state it.
            </p>
          </>
        )}
      </dd>
    </div>
  );
}

function FoundValue({
  field,
}: {
  field: Extract<ExtractedField, { state: "found" }>;
}) {
  return (
    <>
      <p dir="auto" className="text-sm break-words">
        {field.value}
      </p>
      {field.items && field.items.length > 0 && (
        <ul className="flex flex-wrap gap-1.5" aria-label="Categories read">
          {field.items.map((item, index) => (
            <li key={`${item}-${index}`}>
              <Badge
                variant="outline"
                dir="auto"
                className="h-auto rounded-md border-hairline py-0.5 font-normal whitespace-normal text-ink-2"
              >
                {item}
              </Badge>
            </li>
          ))}
        </ul>
      )}
      <Quote text={field.quote} />
    </>
  );
}

// The exact text a value came from, as written (Arabic stays right to left).
export function Quote({
  text,
  className,
}: {
  text: string;
  className?: string;
}) {
  return (
    <figure className={cn("flex flex-col gap-1", className)}>
      <figcaption className="text-xs text-muted-foreground">
        Source text
      </figcaption>
      <blockquote
        dir="auto"
        className="rounded-md bg-sunken px-3 py-2 text-[13px] leading-5 break-words whitespace-pre-line text-ink-2"
      >
        {text}
      </blockquote>
    </figure>
  );
}

function StateBadge({ children }: { children: React.ReactNode }) {
  return (
    <Badge
      variant="outline"
      className="rounded-md border-border text-muted-foreground"
    >
      {children}
    </Badge>
  );
}
