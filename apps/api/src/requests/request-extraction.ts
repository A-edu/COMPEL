import type { DocumentKind, Prisma } from '@prisma/client';
import {
  EXTRACT_STEP,
  type ExtractedField,
  type ExtractionResult,
  readExtraction,
} from '../pipeline/extraction.js';
import {
  FIELD_NAMES,
  type FieldId,
  PROVIDER_FIELDS,
  REQUESTER_FIELDS,
} from '../pipeline/rule-set.js';

// The extracted fields of a request (Sprint 3 spec §3.3, §9.2): what the
// latest pipeline run read from each document, for the officer's case view
// and the provider's request page. Never for the requester (§3.6). Read
// through readExtraction(), so a field left out, or a found value with no
// quote, shows as not found, never as found.

export type ExtractedFieldView = {
  fieldId: FieldId;
  name: string;
} & (
  | { state: 'found'; value: string; quote: string; items?: string[] }
  | { state: 'not_found' }
  | { state: 'ambiguous'; note: string | null }
);

export interface DocumentExtractionView {
  documentId: string;
  documentName: string;
  kind: DocumentKind;
  // When the document was read; null for an extraction saved without it.
  extractedAt: string | null;
  fields: ExtractedFieldView[];
}

export interface ExtractionView {
  runId: string;
  // The model that read the documents ('none' when no document needed it,
  // e.g. only DOCX files) and the version of the extraction instructions
  // (§2.9).
  model: string;
  instructionsVersion: string;
  // Request form first, then supporting documents, then the RoPA entry.
  documents: DocumentExtractionView[];
}

// The extraction of the latest run that ended, or null when the request has
// had no run or that run saved no extraction. A run that failed part-way
// shows the documents it had read. Callers have already scoped the request.
export async function extractionOf(
  db: Prisma.TransactionClient,
  requestId: string,
): Promise<ExtractionView | null> {
  const run = await db.pipelineRun.findFirst({
    where: { requestId, state: { in: ['COMPLETED', 'FAILED'] } },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: { id: true, stepResults: true },
  });
  const results = (run?.stepResults ?? {}) as Record<string, unknown>;
  const saved = results[EXTRACT_STEP] as Partial<ExtractionResult> | undefined;
  if (!run || !saved || !Array.isArray(saved.documents)) return null;

  const read = new Map(
    saved.documents
      .filter((doc) => doc && typeof doc.documentId === 'string')
      .map((doc) => [doc.documentId, doc]),
  );
  const documents = await db.document.findMany({
    where: { requestId, id: { in: [...read.keys()] } },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: { id: true, kind: true, originalName: true },
  });
  if (documents.length === 0) return null;
  const extraction = readExtraction(results, documents);

  const order: DocumentKind[] = ['REQUEST_FORM', 'SUPPORTING', 'ROPA'];
  const ordered = documents
    .map((doc, index) => ({ doc, index }))
    .sort(
      (x, y) =>
        order.indexOf(x.doc.kind) - order.indexOf(y.doc.kind) ||
        x.index - y.index,
    )
    .map(({ doc }) => doc);

  return {
    runId: run.id,
    model: typeof saved.model === 'string' ? saved.model : 'none',
    instructionsVersion:
      typeof saved.instructionsVersion === 'string'
        ? saved.instructionsVersion
        : 'unknown',
    documents: ordered.map((doc) => {
      const fields: readonly FieldId[] =
        doc.kind === 'ROPA' ? PROVIDER_FIELDS : REQUESTER_FIELDS;
      const extractedAt = read.get(doc.id)?.extractedAt;
      return {
        documentId: doc.id,
        documentName: doc.originalName,
        kind: doc.kind,
        extractedAt:
          typeof extractedAt === 'string' && extractedAt !== ''
            ? extractedAt
            : null,
        fields: fields.map((fieldId) => {
          const reading = extraction
            .readings(fieldId)
            .find((r) => r.documentId === doc.id);
          return fieldView(fieldId, reading?.value ?? { state: 'not_found' });
        }),
      };
    }),
  };
}

// Only what the view needs, so nothing else stored in the extraction is
// passed on.
function fieldView(
  fieldId: FieldId,
  field: ExtractedField,
): ExtractedFieldView {
  const name = FIELD_NAMES[fieldId];
  if (field.state === 'found') {
    const items = Array.isArray(field.items)
      ? field.items.filter((item): item is string => typeof item === 'string')
      : undefined;
    return {
      fieldId,
      name,
      state: 'found',
      value: field.value,
      quote: field.quote,
      ...(items ? { items } : {}),
    };
  }
  if (field.state === 'ambiguous') {
    return {
      fieldId,
      name,
      state: 'ambiguous',
      note:
        typeof field.note === 'string' && field.note.trim() !== ''
          ? field.note
          : null,
    };
  }
  return { fieldId, name, state: 'not_found' };
}
