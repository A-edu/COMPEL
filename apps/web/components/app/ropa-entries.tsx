import { formatDateTime } from "@/lib/format";
import { FileRow } from "./file-row";

// The provider's RoPA entry and every correction of it (Sprint 3 spec §10),
// each downloadable. Newest first: the latest is the one the automated
// review reads; the original and earlier corrections stay on record. With
// no correction, just the entry. Officer and provider only.

interface RopaDocument {
  id: string;
  originalName: string;
}

export interface RopaResponse {
  ropaDocument: RopaDocument;
  createdAt: string;
  corrections: { createdAt: string; document: RopaDocument }[];
}

export function RopaEntries({
  requestId,
  response,
  basePath,
}: {
  requestId: string;
  response: RopaResponse;
  // Officers open documents through their own route.
  basePath?: string;
}) {
  const corrections = response.corrections ?? [];
  if (corrections.length === 0) {
    return (
      <FileRow
        requestId={requestId}
        document={response.ropaDocument}
        basePath={basePath}
      />
    );
  }

  // Corrections arrive oldest first; the last is the current entry.
  const entries = [
    ...corrections
      .map((c, index) => ({
        document: c.document,
        time: c.createdAt,
        label:
          index === corrections.length - 1
            ? "Current · corrected"
            : "Corrected",
      }))
      .reverse(),
    {
      document: response.ropaDocument,
      time: response.createdAt,
      label: "Original · submitted",
    },
  ];

  return (
    <ul className="flex flex-col gap-3">
      {entries.map((entry) => (
        <li key={entry.document.id} className="flex flex-col gap-1">
          <span className="text-[13px] text-muted-foreground tabular-nums">
            {entry.label}{" "}
            <time dateTime={entry.time}>{formatDateTime(entry.time)}</time>
          </span>
          <FileRow
            requestId={requestId}
            document={entry.document}
            basePath={basePath}
          />
        </li>
      ))}
    </ul>
  );
}
