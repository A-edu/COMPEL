import type { NestExpressApplication } from '@nestjs/platform-express';
import { PrismaClient, type User } from '@prisma/client';
import request from 'supertest';
import type { PipelineRunner } from '../src/pipeline/pipeline-runner.service.js';
import type { PipelineStep } from '../src/pipeline/pipeline-steps.js';
import { CHECKS } from '../src/pipeline/rule-set.js';
import { PROVIDER_ONLY_CORRECTION } from '../src/requests/request-correction.service.js';
import { REQUEST_NOT_FOUND } from '../src/requests/request-scope.js';
import { NOT_FLAGGED } from '../src/requests/review-decision.service.js';
import { buildPlaceholderPdf } from '../src/seed/placeholder-pdf.js';
import {
  createTestApp,
  loginAs,
  type MockMailTransport,
  type ResettableThrottlerStorage,
} from './auth-helpers.js';
import {
  createEntityFixtures,
  createOfficer,
  createTestRequest,
  type EntityFixture,
} from './fixtures.js';
import { findingsFor, standInChecks, useSteps } from './pipeline-helpers.js';

// Sprint 3 spec §12: access and isolation, with entities A, B and C, a
// request from A to B, and a compliance officer. Stand-in checks stand where
// extraction (§6) and the purpose check (§7.3) will be.
//

const ROPA_PDF = buildPlaceholderPdf(['SYNTHETIC — DEMO DATA', 'RoPA entry']);
const OBJECTION = 'Objection text only the provider and officers may read.';
const JUSTIFICATION = 'The retention period is missing from the request.';
const UNKNOWN_ID = 'c000000000000000000000000';

// Text the checks below put in findings on the RoPA entry and in every
// finding's evidence (secretChecks()).
const ROPA_SECRET = 'Quoted from the RoPA entry';
const EVIDENCE_SECRET = 'Quoted as evidence';
// Text the stand-in extraction reads from the documents (standInExtract()).
const EXTRACTED_SECRET = 'Read from a document by the extraction';
const AMBIGUOUS_NOTE = 'Part of the document has no text layer.';

// The checks that involve the RoPA entry, which the requester never sees
// (§3.6), and their names.
const ROPA_CHECKS = CHECKS.filter((c) => !c.requesterVisible);

// Nothing of these may ever reach the requester, before or after an
// outcome: the findings on the RoPA, the purpose comparison, the evidence,
// the flag sources and texts, the RoPA document, the position, the
// justification, who decided and the not-cleared summary.
const ALWAYS_HIDDEN = [
  ...ROPA_CHECKS.map((c) => c.id),
  'Purpose compatibility',
  'Collection purpose',
  ROPA_SECRET,
  EVIDENCE_SECRET,
  EXTRACTED_SECRET,
  AMBIGUOUS_NOTE,
  'extraction',
  'instructionsVersion',
  'correctable',
  'corrections',
  'evidence',
  'superseded',
  'summary',
  'trigger',
  'requesterVisible',
  'PIPELINE',
  'PROVIDER_OBJECTION',
  OBJECTION,
  JUSTIFICATION,
  'ropa-entry.pdf',
  'ENDORSED',
  'OBJECTED',
  'flagReasons',
  'flagged',
  'madeBy',
  'Not auto-cleared',
];

// Before an outcome, nothing of the report either: no finding at all, not
// even on the requester's own documents (§4.1).
const NEVER_FOR_THE_REQUESTER = [
  ...ALWAYS_HIDDEN,
  'FL-05',
  'Law Art',
  'IR Art',
  'stand-in',
  'finding',
  'report',
];

// Stand-in checks as findingsFor(results), with RoPA text in every RoPA
// finding's explanation and evidence in every finding, so a test can show
// none of it reaches the requester.
function secretChecks(
  results: Parameters<typeof findingsFor>[0] = {},
): PipelineStep[] {
  return [
    {
      name: 'secret-checks',
      run: async (ctx) => ({
        result: {
          findings: findingsFor(results, ctx.ruleSetVersion).map((f) => ({
            ...f,
            explanation: f.requesterVisible
              ? f.explanation
              : `${f.explanation} ${ROPA_SECRET}.`,
            evidence: [
              {
                documentId: 'stand-in-document',
                documentName: f.requesterVisible
                  ? 'request-form.pdf'
                  : 'ropa-entry.pdf',
                documentKind: f.requesterVisible ? 'REQUEST_FORM' : 'ROPA',
                field: f.requesterVisible ? 'F-R5' : 'F-P2',
                state: 'found',
                value: EVIDENCE_SECRET,
                quote: EVIDENCE_SECRET,
              },
            ],
          })),
        },
      }),
    },
  ];
}

// A stand-in extraction step (§3.3): for every requester document, F-R1
// found, F-R2 ambiguous with a note, F-R3 "found" with no quote (which must
// read as not found) and the rest left out; for the RoPA entry, F-P2 found
// with items and the rest not found.
const standInExtract: PipelineStep = {
  name: 'extract',
  run: async (ctx) => ({
    result: {
      model: 'stand-in-model',
      instructionsVersion: 'extract-test',
      documents: ctx.documents.map((doc) => ({
        documentId: doc.id,
        kind: doc.kind,
        extractedAt: '2026-11-30T08:00:00.000Z',
        fields:
          doc.kind === 'ROPA'
            ? {
                'F-P2': {
                  state: 'found',
                  value: `${EXTRACTED_SECRET} (RoPA)`,
                  quote: `${EXTRACTED_SECRET} (RoPA).`,
                  items: ['one', 'two'],
                },
                'F-P8': { state: 'not_found' },
              }
            : {
                'F-R1': {
                  state: 'found',
                  value: EXTRACTED_SECRET,
                  quote: `${EXTRACTED_SECRET}.`,
                },
                'F-R2': { state: 'ambiguous', note: AMBIGUOUS_NOTE },
                'F-R3': { state: 'found', value: 'No quote', quote: '' },
              },
      })),
    },
  }),
};

// The requester's reduced report of findingsFor(results): the current
// requester-visible checks in rule-set order, and nothing else of them.
function expectedReduced(
  outcome: 'APPROVED' | 'REJECTED',
  results: Parameters<typeof findingsFor>[0] = {},
) {
  return {
    outcome,
    findings: findingsFor(results)
      .filter((f) => f.requesterVisible)
      .map(
        ({
          checkId,
          checkName,
          result,
          citation,
          ruleSetVersion,
          explanation,
        }) => ({
          checkId,
          checkName,
          result,
          citation,
          ruleSetVersion,
          explanation,
        }),
      ),
  };
}

// The keys of the requester's detail, all of them (Sprint 2 spec §4,
// Sprint 3 spec §2.7).
const REQUESTER_DETAIL_KEYS = [
  'createdAt',
  'documents',
  'id',
  'myRole',
  'providingEntity',
  'reference',
  'requestingEntity',
  'status',
  'title',
];

// A step that waits until the test opens it, so the run can be watched.
function gatedStep() {
  let open!: () => void;
  let entered!: () => void;
  const opened = new Promise<void>((resolve) => (open = resolve));
  const started = new Promise<void>((resolve) => (entered = resolve));
  const step: PipelineStep = {
    name: 'gate',
    async run() {
      entered();
      await opened;
      return { result: {} };
    },
  };
  return { step, open, started };
}

describe('Sprint 3 access and isolation (e2e, §12)', () => {
  const prisma = new PrismaClient();
  const steps: PipelineStep[] = standInChecks();
  let app: NestExpressApplication;
  let mail: MockMailTransport;
  let throttler: ResettableThrottlerStorage;
  let pipeline: PipelineRunner;
  let fixtures: Awaited<ReturnType<typeof createEntityFixtures>>;
  let a: EntityFixture;
  let b: EntityFixture;
  let c: EntityFixture;
  let officer: User;
  const cookies = { a: '', b: '', c: '', officer: '' };
  let mailAfterLogin: number;

  const server = () => app.getHttpServer();
  const get = (path: string, cookie: string) =>
    request(server()).get(`/api${path}`).set('Cookie', cookie);

  const newRequest = async (title = 'Isolation request') =>
    (await createTestRequest(prisma, { from: a, to: b, title })).request;

  function respond(
    id: string,
    { position = 'ENDORSED', cookie = cookies.b, extra = {} } = {} as {
      position?: string;
      cookie?: string;
      extra?: Record<string, string>;
    },
  ) {
    const req = request(server())
      .post(`/api/requests/${id}/response`)
      .set('Cookie', cookie)
      .field('position', position);
    if (position === 'OBJECTED') req.field('objectionReason', OBJECTION);
    for (const [key, value] of Object.entries(extra)) req.field(key, value);
    return req.attach('ropaDocument', ROPA_PDF, {
      filename: 'ropa-entry.pdf',
      contentType: 'application/pdf',
    });
  }

  const correct = (id: string, cookie: string) =>
    request(server())
      .post(`/api/requests/${id}/corrections`)
      .set('Cookie', cookie)
      .attach('ropaDocument', ROPA_PDF, {
        filename: 'ropa-corrected.pdf',
        contentType: 'application/pdf',
      });

  const decide = (id: string, cookie: string, body: object = {}) =>
    request(server())
      .post(`/api/review/requests/${id}/decision`)
      .set('Cookie', cookie)
      .send({ outcome: 'REJECTED', justification: JUSTIFICATION, ...body });

  async function rowOf(direction: string, cookie: string, id: string) {
    const res = await get(`/requests?direction=${direction}`, cookie).expect(
      200,
    );
    return (res.body as Record<string, unknown>[]).find((r) => r.id === id);
  }

  async function queueIds(view: string) {
    const res = await get(
      `/review/requests?view=${view}`,
      cookies.officer,
    ).expect(200);
    return (res.body.items as { id: string }[]).map((r) => r.id);
  }

  // Everything the requester can fetch about a request: its detail, its row
  // in the sent list, and its RoPA document if it tries.
  async function requesterView(id: string) {
    const detail = await get(`/requests/${id}`, cookies.a).expect(200);
    const row = await rowOf('sent', cookies.a, id);
    const ropa = await prisma.document.findFirst({
      where: { requestId: id, kind: 'ROPA' },
    });
    const download = ropa
      ? await get(`/requests/${id}/documents/${ropa.id}`, cookies.a).expect(404)
      : undefined;
    return { detail, row, download };
  }

  function expectNothingForTheRequester(...texts: string[]) {
    for (const text of texts) {
      for (const secret of NEVER_FOR_THE_REQUESTER) {
        expect(text).not.toContain(secret);
      }
    }
  }

  // After an outcome the requester has its reduced report, and still none
  // of the rest.
  function expectOnlyTheReducedReport(...texts: string[]) {
    for (const text of texts) {
      for (const secret of ALWAYS_HIDDEN) {
        expect(text).not.toContain(secret);
      }
    }
  }

  // A request from A to B, the provider's response and its run, ended with
  // what the stand-in checks found.
  async function reviewed(
    findings: Parameters<typeof standInChecks>[0] = {},
    position = 'ENDORSED',
  ) {
    useSteps(steps, secretChecks(findings));
    const req = await newRequest();
    await respond(req.id, { position }).expect(201);
    await pipeline.drain();
    return req;
  }

  beforeAll(async () => {
    ({ app, mail, throttler, pipeline } = await createTestApp({ steps }));
    fixtures = await createEntityFixtures(prisma, 4);
    const [sdaia] = fixtures.entities.slice(3);
    [a, b, c] = fixtures.entities;
    officer = await createOfficer(prisma, sdaia);
    for (const [key, email] of [
      ['a', a.dpo.email],
      ['b', b.dpo.email],
      ['c', c.dpo.email],
      ['officer', officer.email],
    ] as const) {
      throttler.reset();
      cookies[key] = await loginAs(app, mail, email);
    }
    mailAfterLogin = mail.sent.length;
  });

  beforeEach(() => throttler.reset());

  afterAll(async () => {
    // Sprint 3 sends no request emails (§2.15): nobody, C included, got one.
    expect(mail.sent.length).toBe(mailAfterLogin);
    await fixtures?.cleanup();
    await app?.close();
    await prisma.$disconnect();
  });

  describe('before an outcome', () => {
    it('A sees "Under automated review" then "Under review", and nothing of the findings, the reasons or the RoPA', async () => {
      const gate = gatedStep();
      useSteps(steps, [
        gate.step,
        ...secretChecks({ 'FL-05': 'NOT_FOUND', 'CD-04': 'INCONSISTENT' }),
      ]);
      const req = await newRequest();
      await respond(req.id).expect(201);
      await gate.started;

      // Under automated review: every party and the officer see it.
      const during = await requesterView(req.id);
      expect(during.detail.body.status).toBe('UNDER_AUTOMATED_REVIEW');
      expect(Object.keys(during.detail.body).sort()).toEqual(
        REQUESTER_DETAIL_KEYS,
      );
      expect(during.row).toMatchObject({ status: 'UNDER_AUTOMATED_REVIEW' });
      expect(during.row).not.toHaveProperty('underReview');
      const provider = await get(`/requests/${req.id}`, cookies.b).expect(200);
      expect(provider.body.status).toBe('UNDER_AUTOMATED_REVIEW');
      expect(provider.body).not.toHaveProperty('flagged');

      gate.open();
      await pipeline.drain();

      // Flagged: A sees only "Under review".
      const after = await requesterView(req.id);
      expect(after.detail.body).toMatchObject({
        status: 'PROVIDER_RESPONDED',
        underReview: true,
      });
      expect(Object.keys(after.detail.body).sort()).toEqual(
        [...REQUESTER_DETAIL_KEYS, 'underReview'].sort(),
      );
      expect(after.row).toMatchObject({
        status: 'PROVIDER_RESPONDED',
        underReview: true,
      });
      expectNothingForTheRequester(
        during.detail.text,
        JSON.stringify(during.row),
        after.detail.text,
        JSON.stringify(after.row),
        JSON.stringify(after.download?.body),
      );
    });

    it('A cannot tell a request a check flagged from one the provider objected to', async () => {
      const byCheck = await reviewed({ 'FL-05': 'NOT_FOUND' });
      const byObjection = await reviewed({}, 'OBJECTED');

      const strip = (body: Record<string, unknown>) => {
        const { id, reference, createdAt, documents, ...rest } = body;
        void [id, reference, createdAt, documents];
        return rest;
      };
      const [x, y] = await Promise.all(
        [byCheck, byObjection].map((r) =>
          get(`/requests/${r.id}`, cookies.a).expect(200),
        ),
      );
      expect(strip(x.body)).toEqual(strip(y.body));
      expectNothingForTheRequester(x.text, y.text);
    });

    it('A keeps seeing "Responded" for a request flagged before Sprint 3', async () => {
      const req = await newRequest('Before Sprint 3');
      await prisma.flagReason.create({
        data: {
          requestId: req.id,
          source: 'PROVIDER_OBJECTION',
          text: OBJECTION,
        },
      });
      await prisma.dataSharingRequest.update({
        where: { id: req.id },
        data: { status: 'PROVIDER_RESPONDED' },
      });

      const { detail, row } = await requesterView(req.id);
      expect(detail.body.status).toBe('PROVIDER_RESPONDED');
      expect(detail.body).not.toHaveProperty('underReview');
      expect(row).not.toHaveProperty('underReview');
    });
  });

  describe('after an outcome', () => {
    it('A sees the system’s approval with its reduced report, and nothing from the RoPA or the position', async () => {
      const req = await reviewed();

      const { detail, row, download } = await requesterView(req.id);
      expect(detail.body.status).toBe('APPROVED');
      expect(Object.keys(detail.body).sort()).toEqual(
        [...REQUESTER_DETAIL_KEYS, 'report'].sort(),
      );
      expect(detail.body.report).toEqual(expectedReduced('APPROVED'));
      expect(row).toMatchObject({ status: 'APPROVED' });
      // The list carries no report, before or after an outcome.
      expectNothingForTheRequester(
        JSON.stringify(row),
        JSON.stringify(download?.body),
      );
      expectOnlyTheReducedReport(detail.text);
    });

    it('A sees an officer’s decision on a flagged request, and never the justification or the reasons', async () => {
      const req = await reviewed({
        'FL-05': 'NOT_FOUND',
        'CD-04': 'INCONSISTENT',
      });
      await decide(req.id, cookies.officer).expect(201);

      const { detail, row } = await requesterView(req.id);
      expect(detail.body.status).toBe('REJECTED');
      expect(Object.keys(detail.body).sort()).toEqual(
        [...REQUESTER_DETAIL_KEYS, 'report'].sort(),
      );
      expect(detail.body.report).toEqual(
        expectedReduced('REJECTED', {
          'FL-05': 'NOT_FOUND',
          'CD-04': 'INCONSISTENT',
        }),
      );
      expectNothingForTheRequester(JSON.stringify(row));
      expectOnlyTheReducedReport(detail.text);
    });

    it('A sees the reduced report: only checks on its own documents, their results and clauses, and the outcome (§9.1)', async () => {
      // Flagged by the purpose comparison and the RoPA's retention period,
      // as the demo's D2 is, and by an objection.
      const req = await reviewed(
        { 'PC-01': 'INCOMPATIBLE', 'FL-12': 'NOT_FOUND', 'FL-01': 'FAILED' },
        'OBJECTED',
      );
      await decide(req.id, cookies.officer).expect(201);

      const { detail } = await requesterView(req.id);
      const report = detail.body.report as {
        outcome: string;
        findings: Record<string, unknown>[];
      };
      expect(report.outcome).toBe('REJECTED');
      expect(report.findings.map((f) => f.checkId)).toEqual(
        CHECKS.filter((c) => c.requesterVisible).map((c) => c.id),
      );
      for (const f of report.findings) {
        expect(Object.keys(f).sort()).toEqual([
          'checkId',
          'checkName',
          'citation',
          'explanation',
          'result',
          'ruleSetVersion',
        ]);
      }
      expect(report.findings[0]).toMatchObject({
        checkId: 'FL-01',
        result: 'FAILED',
        citation: 'IR Art 21(1)',
      });
      expectOnlyTheReducedReport(detail.text);
    });

    it('A gets no report for a request decided without a pipeline run', async () => {
      const req = await newRequest('Decided before Sprint 3');
      await prisma.$transaction([
        prisma.flagReason.create({
          data: {
            requestId: req.id,
            source: 'PROVIDER_OBJECTION',
            text: OBJECTION,
          },
        }),
        prisma.dataSharingRequest.update({
          where: { id: req.id },
          data: { status: 'PROVIDER_RESPONDED' },
        }),
      ]);
      await decide(req.id, cookies.officer).expect(201);

      const { detail } = await requesterView(req.id);
      expect(detail.body.status).toBe('REJECTED');
      expect(Object.keys(detail.body).sort()).toEqual(REQUESTER_DETAIL_KEYS);
      const provider = await get(`/requests/${req.id}`, cookies.b).expect(200);
      expect(provider.body.report).toBeNull();
      const officerCase = await get(
        `/review/requests/${req.id}`,
        cookies.officer,
      ).expect(200);
      expect(officerCase.body.report).toBeNull();
    });
  });

  describe('B, the provider', () => {
    it('sees its request flagged, and opens its own RoPA entry', async () => {
      const req = await reviewed({ 'CD-04': 'INCONSISTENT' });

      const detail = await get(`/requests/${req.id}`, cookies.b).expect(200);
      expect(detail.body).toMatchObject({
        status: 'PROVIDER_RESPONDED',
        flagged: true,
        providerResponse: { position: 'ENDORSED' },
      });
      expect(detail.body).not.toHaveProperty('underReview');
      expect(await rowOf('received', cookies.b, req.id)).toMatchObject({
        flagged: true,
      });
      const ropaId = detail.body.providerResponse.ropaDocument.id as string;
      await get(`/requests/${req.id}/documents/${ropaId}`, cookies.b).expect(
        200,
      );
    });

    it('sees its full report: every check, superseded findings, the evidence and the summary (§9.1)', async () => {
      const req = await reviewed({
        'PC-01': 'INCOMPATIBLE',
        'FL-12': 'NOT_FOUND',
      });

      const detail = await get(`/requests/${req.id}`, cookies.b).expect(200);
      const report = detail.body.report;
      expect(report.outcome).toBe('FLAGGED');
      expect(
        report.findings.map((f: { checkId: string }) => f.checkId),
      ).toEqual(CHECKS.map((c) => c.id));
      expect(detail.text).toContain(ROPA_SECRET);
      expect(detail.text).toContain(EVIDENCE_SECRET);
      expect(report.summary).toBe(
        'Not auto-cleared. 2 checks did not pass: FL-12 Retention period (not found); PC-01 Purpose compatibility (incompatible).',
      );
      // The officer gets the same report.
      const officerCase = await get(
        `/review/requests/${req.id}`,
        cookies.officer,
      ).expect(200);
      const { generatedAt: _a, ...forProvider } = report;
      const { generatedAt: _b, ...forOfficer } = officerCase.body.report;
      void [_a, _b];
      expect(forOfficer).toEqual(forProvider);
    });

    it('sees, once decided, the report stored with the decision, which nothing changes afterwards (§9.3)', async () => {
      const req = await reviewed({ 'FL-12': 'NOT_FOUND' });
      await decide(req.id, cookies.officer).expect(201);
      const stored = await prisma.decision.findUniqueOrThrow({
        where: { requestId: req.id },
      });

      // A finding written after the decision is not in the report served.
      const run = await prisma.pipelineRun.findFirstOrThrow({
        where: { requestId: req.id },
      });
      await prisma.finding.create({
        data: {
          requestId: req.id,
          runId: run.id,
          checkId: 'FL-01',
          checkName: 'Request purpose',
          result: 'FAILED',
          citation: 'IR Art 21(1)',
          ruleSetVersion: '9.9',
          requesterVisible: true,
          explanation: 'Written after the decision.',
          evidence: [],
        },
      });

      for (const [path, cookie] of [
        [`/requests/${req.id}`, cookies.b],
        [`/review/requests/${req.id}`, cookies.officer],
      ] as const) {
        const res = await get(path, cookie).expect(200);
        expect(res.body.report).toEqual(stored.report);
        expect(res.text).not.toContain('Written after the decision.');
      }
      const requester = await get(`/requests/${req.id}`, cookies.a).expect(200);
      expect(requester.text).not.toContain('Written after the decision.');

      for (const method of ['patch', 'put', 'delete'] as const) {
        for (const [path, cookie] of [
          [`/api/requests/${req.id}/report`, cookies.b],
          [`/api/requests/${req.id}/report`, cookies.a],
          [`/api/review/requests/${req.id}/report`, cookies.officer],
          [`/api/review/requests/${req.id}/decision`, cookies.officer],
        ] as const) {
          await request(server())
            [method](path)
            .set('Cookie', cookie)
            .send({ report: null })
            .expect(404);
        }
      }
      await expect(
        prisma.decision.findUniqueOrThrow({ where: { requestId: req.id } }),
      ).resolves.toEqual(stored);
    });

    it('sees its extracted fields, with the text each came from, and so does the officer; A never does (§9.2)', async () => {
      useSteps(steps, [
        standInExtract,
        ...secretChecks({ 'FL-12': 'NOT_FOUND' }),
      ]);
      const req = await newRequest();
      await respond(req.id).expect(201);
      await pipeline.drain();

      const provider = await get(`/requests/${req.id}`, cookies.b).expect(200);
      const officerCase = await get(
        `/review/requests/${req.id}`,
        cookies.officer,
      ).expect(200);
      const extraction = provider.body.extraction;
      expect(officerCase.body.extraction).toEqual(extraction);
      expect(extraction).toMatchObject({
        model: 'stand-in-model',
        instructionsVersion: 'extract-test',
      });
      expect(extraction.documents.map((d: { kind: string }) => d.kind)).toEqual(
        ['REQUEST_FORM', 'ROPA'],
      );

      const [form, ropa] = extraction.documents;
      expect(form).toMatchObject({
        documentName: expect.any(String),
        extractedAt: '2026-11-30T08:00:00.000Z',
      });
      expect(form.fields.map((f: { fieldId: string }) => f.fieldId)).toEqual([
        'F-R1',
        'F-R2',
        'F-R3',
        'F-R4',
        'F-R5',
        'F-R6',
      ]);
      expect(form.fields[0]).toEqual({
        fieldId: 'F-R1',
        name: 'Request purpose',
        state: 'found',
        value: EXTRACTED_SECRET,
        quote: `${EXTRACTED_SECRET}.`,
      });
      expect(form.fields[1]).toEqual({
        fieldId: 'F-R2',
        name: 'Request legal basis',
        state: 'ambiguous',
        note: AMBIGUOUS_NOTE,
      });
      // A value with no quote is never presented as found (§2.8).
      expect(form.fields[2]).toEqual({
        fieldId: 'F-R3',
        name: 'Public interest and mandate',
        state: 'not_found',
      });
      expect(form.fields[3]).toMatchObject({ state: 'not_found' });
      expect(ropa.fields).toHaveLength(8);
      expect(ropa.fields[1]).toMatchObject({
        fieldId: 'F-P2',
        state: 'found',
        items: ['one', 'two'],
      });

      // The requester gets none of it, before or after the outcome.
      const before = await requesterView(req.id);
      expect(before.detail.body).not.toHaveProperty('extraction');
      expectNothingForTheRequester(before.detail.text);
      await decide(req.id, cookies.officer).expect(201);
      const after = await requesterView(req.id);
      expect(after.detail.body).not.toHaveProperty('extraction');
      expectOnlyTheReducedReport(after.detail.text, JSON.stringify(after.row));
    });

    it('sees no extracted fields for a request with no pipeline run, and the officer neither', async () => {
      const req = await newRequest('No run');
      await prisma.dataSharingRequest.update({
        where: { id: req.id },
        data: { status: 'PROVIDER_RESPONDED' },
      });
      await prisma.flagReason.create({
        data: {
          requestId: req.id,
          source: 'PROVIDER_OBJECTION',
          text: OBJECTION,
        },
      });

      const provider = await get(`/requests/${req.id}`, cookies.b).expect(200);
      expect(provider.body.extraction).toBeNull();
      const officerCase = await get(
        `/review/requests/${req.id}`,
        cookies.officer,
      ).expect(200);
      expect(officerCase.body.extraction).toBeNull();
    });
    it('sees its own corrections, and opens them; A sees nothing of them (§10)', async () => {
      const req = await reviewed({ 'FL-12': 'NOT_FOUND' });
      const before = await requesterView(req.id);
      await correct(req.id, cookies.b).expect(201);
      await pipeline.drain();

      const detail = await get(`/requests/${req.id}`, cookies.b).expect(200);
      const corrections = detail.body.providerResponse.corrections as {
        createdAt: string;
        document: { id: string; originalName: string };
      }[];
      expect(corrections).toHaveLength(1);
      expect(corrections[0].document.originalName).toBe('ropa-corrected.pdf');
      await get(
        `/requests/${req.id}/documents/${corrections[0].document.id}`,
        cookies.b,
      ).expect(200);

      const after = await requesterView(req.id);
      expect(after.detail.body).toEqual(before.detail.body);
      expect(after.row).toEqual(before.row);
      await get(
        `/requests/${req.id}/documents/${corrections[0].document.id}`,
        cookies.a,
      ).expect(404);
      expectNothingForTheRequester(
        after.detail.text,
        JSON.stringify(after.row),
      );
      expect(after.detail.text).not.toContain('ropa-corrected.pdf');
    });
  });

  describe('C, another entity', () => {
    it('sees nothing about the request in any list or view, before or after the outcome', async () => {
      const gate = gatedStep();
      useSteps(steps, [gate.step, ...standInChecks({ 'FL-05': 'NOT_FOUND' })]);
      const req = await newRequest();
      await respond(req.id).expect(201);
      await gate.started;

      const expectHidden = async () => {
        const detail = await get(`/requests/${req.id}`, cookies.c).expect(404);
        const unknown = await get(`/requests/${UNKNOWN_ID}`, cookies.c).expect(
          404,
        );
        expect(detail.body).toEqual({ message: REQUEST_NOT_FOUND });
        expect(unknown.body).toEqual(detail.body);
        const docs = await prisma.document.findMany({
          where: { requestId: req.id },
        });
        for (const doc of docs) {
          await get(
            `/requests/${req.id}/documents/${doc.id}`,
            cookies.c,
          ).expect(404);
        }
        for (const direction of ['sent', 'received']) {
          await expect(
            rowOf(direction, cookies.c, req.id),
          ).resolves.toBeUndefined();
        }
      };

      await expectHidden();
      gate.open();
      await pipeline.drain();
      await expectHidden();
      await decide(req.id, cookies.officer).expect(201);
      await expectHidden();
    });
  });

  describe('the officer', () => {
    it('sees the request in the queue while it is under automated review, and cannot decide it', async () => {
      const gate = gatedStep();
      useSteps(steps, [gate.step, ...standInChecks({ 'FL-05': 'NOT_FOUND' })]);
      const req = await newRequest();
      await respond(req.id, { position: 'OBJECTED' }).expect(201);
      await gate.started;

      await expect(queueIds('queue')).resolves.toContain(req.id);
      await expect(queueIds('pending')).resolves.toContain(req.id);
      await expect(queueIds('flagged')).resolves.not.toContain(req.id);
      const body = (
        await get(`/review/requests/${req.id}`, cookies.officer).expect(200)
      ).body;
      expect(body).toMatchObject({
        status: 'UNDER_AUTOMATED_REVIEW',
        flagged: false,
        decision: null,
      });
      const refused = await decide(req.id, cookies.officer).expect(409);
      expect(refused.body).toEqual({ message: NOT_FLAGGED });

      gate.open();
      await pipeline.drain();
      await expect(queueIds('flagged')).resolves.toContain(req.id);
    });
  });

  describe('values sent by the client', () => {
    it('cannot let any DPO record a decision, whatever the body says', async () => {
      const req = await reviewed({ 'FL-05': 'NOT_FOUND' });

      for (const cookie of [cookies.a, cookies.b, cookies.c]) {
        await decide(req.id, cookie, {
          outcome: 'APPROVED',
          madeBy: 'SYSTEM',
          role: 'COMPLIANCE_OFFICER',
        }).expect(404);
      }
      await expect(
        prisma.decision.findUnique({ where: { requestId: req.id } }),
      ).resolves.toBeNull();
    });

    it('cannot make the system approve: a status, decision or entity sent with a response is ignored', async () => {
      useSteps(steps, standInChecks({ 'FL-05': 'NOT_FOUND' }));
      const req = await newRequest();

      await respond(req.id, {
        extra: {
          status: 'APPROVED',
          outcome: 'APPROVED',
          madeBy: 'SYSTEM',
          entityId: a.entity.id,
          providingEntityId: a.entity.id,
        },
      }).expect(201);
      await pipeline.drain();

      const stored = await prisma.dataSharingRequest.findUniqueOrThrow({
        where: { id: req.id },
        include: { decision: true },
      });
      expect(stored).toMatchObject({
        status: 'PROVIDER_RESPONDED',
        providingEntityId: b.entity.id,
        decision: null,
      });
    });

    it('cannot let anyone but the provider respond: A is refused, C and the officer get "not found"', async () => {
      const req = await newRequest();

      await respond(req.id, { cookie: cookies.a }).expect(403);
      await respond(req.id, { cookie: cookies.c }).expect(404);
      await respond(req.id, { cookie: cookies.officer }).expect(404);
      await expect(
        prisma.pipelineRun.count({ where: { requestId: req.id } }),
      ).resolves.toBe(0);
    });

    it('cannot advance a pipeline run from outside: the internal route is not found for every user and token', async () => {
      useSteps(steps, standInChecks());
      const req = await newRequest();
      const held: string[] = [];
      vi.spyOn(pipeline, 'dispatch').mockImplementation((runId: string) => {
        held.push(runId);
        return Promise.resolve();
      });
      await respond(req.id).expect(201);
      vi.restoreAllMocks();

      for (const cookie of [cookies.a, cookies.b, cookies.c, cookies.officer]) {
        for (const token of [undefined, 'guess']) {
          const call = request(server())
            .post(`/api/internal/pipeline-runs/${held[0]}/advance`)
            .set('Cookie', cookie);
          if (token) call.set('x-pipeline-token', token);
          await call.expect(404);
        }
      }
      await expect(
        prisma.pipelineRun.findUniqueOrThrow({ where: { id: held[0] } }),
      ).resolves.toMatchObject({ state: 'QUEUED' });
      await expect(
        prisma.dataSharingRequest.findUniqueOrThrow({ where: { id: req.id } }),
      ).resolves.toMatchObject({ status: 'UNDER_AUTOMATED_REVIEW' });

      // Ends the held run the way the app would.
      await pipeline.advance(held[0]);
      await pipeline.drain();
    });

    it('cannot let anyone but the provider correct: A is refused, C and the officer get "not found" (§10)', async () => {
      const req = await reviewed({ 'FL-12': 'NOT_FOUND' });

      const byA = await correct(req.id, cookies.a).expect(403);
      expect(byA.body).toEqual({ message: PROVIDER_ONLY_CORRECTION });
      const byC = await correct(req.id, cookies.c).expect(404);
      expect(byC.body).toEqual({ message: REQUEST_NOT_FOUND });
      const unknown = await correct(UNKNOWN_ID, cookies.c).expect(404);
      expect(unknown.body).toEqual(byC.body);
      await correct(req.id, cookies.officer).expect(404);
      await expect(
        prisma.correction.count({ where: { requestId: req.id } }),
      ).resolves.toBe(0);
      await expect(
        prisma.pipelineRun.count({ where: { requestId: req.id } }),
      ).resolves.toBe(1);
    });
  });

  it('never records a rejection by the system', async () => {
    await reviewed();
    await reviewed({ 'PC-01': 'INCOMPATIBLE' });

    await expect(
      prisma.decision.count({
        where: { madeBy: 'SYSTEM', outcome: { not: 'APPROVED' } },
      }),
    ).resolves.toBe(0);
  });
});
