import type { NestExpressApplication } from '@nestjs/platform-express';
import { PrismaClient, type User } from '@prisma/client';
import request from 'supertest';
import {
  askedChecks,
  answerWith,
} from '../src/pipeline/checks/check-context.helper-spec.js';
import { CONSISTENCY_STEP } from '../src/pipeline/checks/consistency.step.js';
import { FIELD_CHECK_STEP } from '../src/pipeline/checks/field-check.step.js';
import { PURPOSE_STEP } from '../src/pipeline/checks/purpose.step.js';
import {
  answer,
  demoCase,
  demoFile,
  faithfulAnswer,
  promptOf,
  type DatasetDocument,
} from '../src/pipeline/extract.helper-spec.js';
import {
  EXTRACT_STEP,
  type ExtractionResult,
} from '../src/pipeline/extraction.js';
import { StandInModelClient } from '../src/pipeline/model/stand-in-model-client.js';
import type { PipelineRunner } from '../src/pipeline/pipeline-runner.service.js';
import { PipelineSweeper } from '../src/pipeline/pipeline-sweeper.service.js';
import {
  PIPELINE_STEPS,
  type PipelineStep,
} from '../src/pipeline/pipeline-steps.js';
import { PIPELINE_ERROR_TEXT } from '../src/pipeline/pipeline.constants.js';
import { CHECKS, ROPA_DEPENDENT_CHECKS } from '../src/pipeline/rule-set.js';
import {
  CORRECTION_DECIDED,
  CORRECTION_NO_RUN,
  CORRECTION_NOT_FLAGGED,
  CORRECTION_RUNNING,
  PROVIDER_ONLY_CORRECTION,
} from '../src/requests/request-correction.service.js';
import { REQUEST_NOT_FOUND } from '../src/requests/request-scope.js';
import {
  ALREADY_DECIDED,
  CORRECTED_FIRST,
} from '../src/requests/review-decision.service.js';
import { buildPlaceholderPdf } from '../src/seed/placeholder-pdf.js';
import { createTestApp, loginAs } from './auth-helpers.js';
import {
  createEntityFixtures,
  createOfficer,
  createTestRequest,
  type EntityFixture,
} from './fixtures.js';
import {
  recordSprint2Response,
  standInChecks,
  standInExtraction,
  useSteps,
} from './pipeline-helpers.js';

// Sprint 3 spec §10 (US-21), with §15 questions 4 and 5: the provider
// corrects its RoPA entry on a flagged, undecided request. Stand-in steps,
// except for the D2 -> D3 demo case, which runs the real pipeline steps on
// the demo documents with a stand-in model. No test reaches the real model.

const ROPA_PDF = buildPlaceholderPdf(['SYNTHETIC — DEMO DATA', 'RoPA entry']);
const CORRECTED_PDF = buildPlaceholderPdf([
  'SYNTHETIC — DEMO DATA',
  'Corrected RoPA entry',
]);
const OBJECTION = 'The request asks for more than the purpose needs.';
const JUSTIFICATION = 'Decided by the officer for the correction tests.';
const REQUESTER_ONLY = CHECKS.filter((c) => c.requesterVisible).map(
  (c) => c.id,
);

// A step that waits until the test opens it, so a run can be watched.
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

describe('Correction on a flagged request (e2e, §10)', () => {
  const prisma = new PrismaClient();
  const steps: PipelineStep[] = standInChecks();
  const model = new StandInModelClient();
  let app: NestExpressApplication;
  let pipeline: PipelineRunner;
  let fixtures: Awaited<ReturnType<typeof createEntityFixtures>>;
  let a: EntityFixture;
  let b: EntityFixture;
  let c: EntityFixture;
  let officer: User;
  const cookies = { a: '', b: '', c: '', officer: '' };

  const server = () => app.getHttpServer();
  const get = (path: string, cookie: string) =>
    request(server()).get(`/api${path}`).set('Cookie', cookie);

  const respond = (id: string, position = 'ENDORSED') => {
    const req = request(server())
      .post(`/api/requests/${id}/response`)
      .set('Cookie', cookies.b)
      .field('position', position);
    if (position === 'OBJECTED') req.field('objectionReason', OBJECTION);
    return req.attach('ropaDocument', ROPA_PDF, {
      filename: 'ropa-entry.pdf',
      contentType: 'application/pdf',
    });
  };

  const correct = (
    id: string,
    cookie = cookies.b,
    file: Buffer = CORRECTED_PDF,
    filename = 'ropa-corrected.pdf',
  ) =>
    request(server())
      .post(`/api/requests/${id}/corrections`)
      .set('Cookie', cookie)
      .attach('ropaDocument', file, {
        filename,
        contentType: 'application/pdf',
      });

  const decide = (id: string, outcome = 'REJECTED') =>
    request(server())
      .post(`/api/review/requests/${id}/decision`)
      .set('Cookie', cookies.officer)
      .send({ outcome, justification: JUSTIFICATION });

  // A request from A to B that the stand-in pipeline flagged: FL-12 not
  // found and PC-01 incompatible, as in the demo's D2.
  const flaggedResults = {
    'FL-12': 'NOT_FOUND',
    'PC-01': 'INCOMPATIBLE',
  } as const;
  async function flagged(
    position = 'ENDORSED',
    results: Parameters<typeof standInChecks>[0] = flaggedResults,
  ) {
    const extraction = standInExtraction();
    useSteps(steps, [extraction.step, ...standInChecks(results)]);
    const { request: req } = await createTestRequest(prisma, {
      from: a,
      to: b,
      title: 'Flagged request',
    });
    await respond(req.id, position).expect(201);
    await pipeline.drain();
    return { req, extraction };
  }

  const statusOf = async (id: string) =>
    (await prisma.dataSharingRequest.findUniqueOrThrow({ where: { id } }))
      .status;
  const runsOf = (id: string) =>
    prisma.pipelineRun.findMany({
      where: { requestId: id },
      orderBy: { createdAt: 'asc' },
    });
  const currentFindings = (id: string) =>
    prisma.finding.findMany({ where: { requestId: id, supersededAt: null } });
  const activeReasons = (id: string) =>
    prisma.flagReason.findMany({
      where: { requestId: id, supersededAt: null },
    });

  beforeAll(async () => {
    let mail;
    ({ app, mail, pipeline } = await createTestApp({ steps, model }));
    fixtures = await createEntityFixtures(prisma, 4);
    [a, b, c] = fixtures.entities;
    officer = await createOfficer(prisma, fixtures.entities[3]);
    cookies.a = await loginAs(app, mail, a.dpo.email);
    cookies.b = await loginAs(app, mail, b.dpo.email);
    cookies.c = await loginAs(app, mail, c.dpo.email);
    cookies.officer = await loginAs(app, mail, officer.email);
  });

  afterAll(async () => {
    await pipeline?.drain();
    await fixtures?.cleanup();
    await app?.close();
    await prisma.$disconnect();
  });

  describe('who can correct, and when', () => {
    it('lets only the provider correct: A is refused, C and the officer get "not found"', async () => {
      const { req } = await flagged();

      const byA = await correct(req.id, cookies.a).expect(403);
      expect(byA.body).toEqual({ message: PROVIDER_ONLY_CORRECTION });
      const byC = await correct(req.id, cookies.c).expect(404);
      expect(byC.body).toEqual({ message: REQUEST_NOT_FOUND });
      await correct(req.id, cookies.officer).expect(404);
      await correct('c000000000000000000000000').expect(404);

      await expect(
        prisma.correction.count({ where: { requestId: req.id } }),
      ).resolves.toBe(0);
      await expect(runsOf(req.id)).resolves.toHaveLength(1);
    });

    it('refuses a request that is not flagged: still awaiting the provider', async () => {
      const { request: req } = await createTestRequest(prisma, {
        from: a,
        to: b,
      });
      const res = await correct(req.id).expect(409);
      expect(res.body).toEqual({ message: CORRECTION_NOT_FLAGGED });
    });

    it('refuses a decided request, by the system or by an officer', async () => {
      const { req: approved } = await flagged('ENDORSED', {});
      expect(await statusOf(approved.id)).toBe('APPROVED');
      const bySystem = await correct(approved.id).expect(409);
      expect(bySystem.body).toEqual({ message: CORRECTION_DECIDED });

      const { req } = await flagged();
      await decide(req.id).expect(201);
      const byOfficer = await correct(req.id).expect(409);
      expect(byOfficer.body).toEqual({ message: CORRECTION_DECIDED });
      await expect(
        prisma.correction.count({
          where: { requestId: { in: [approved.id, req.id] } },
        }),
      ).resolves.toBe(0);
    });

    it('refuses a request mid-run: during the first run and during a correction’s re-run', async () => {
      const gate = gatedStep();
      useSteps(steps, [gate.step, ...standInChecks(flaggedResults)]);
      const { request: req } = await createTestRequest(prisma, {
        from: a,
        to: b,
      });
      await respond(req.id).expect(201);
      await gate.started;
      const first = await correct(req.id).expect(409);
      expect(first.body).toEqual({ message: CORRECTION_RUNNING });
      gate.open();
      await pipeline.drain();

      const again = gatedStep();
      useSteps(steps, [again.step, ...standInChecks(flaggedResults)]);
      await correct(req.id).expect(201);
      await again.started;
      const second = await correct(req.id).expect(409);
      expect(second.body).toEqual({ message: CORRECTION_RUNNING });
      again.open();
      await pipeline.drain();

      await expect(
        prisma.correction.count({ where: { requestId: req.id } }),
      ).resolves.toBe(1);
    });

    it('refuses a request flagged before Sprint 3, which the pipeline never checked', async () => {
      const { request: req } = await createTestRequest(prisma, {
        from: a,
        to: b,
      });
      await recordSprint2Response(prisma, {
        requestId: req.id,
        providerUserId: b.dpo.id,
        position: 'OBJECTED',
        objection: OBJECTION,
      });

      const res = await correct(req.id).expect(409);
      expect(res.body).toEqual({ message: CORRECTION_NO_RUN });
      await expect(runsOf(req.id)).resolves.toHaveLength(0);
    });

    it('needs a PDF or DOCX file, and keeps nothing otherwise', async () => {
      const { req } = await flagged();
      await request(server())
        .post(`/api/requests/${req.id}/corrections`)
        .set('Cookie', cookies.b)
        .expect(400);
      await correct(
        req.id,
        cookies.b,
        Buffer.from('not a pdf'),
        'notes.txt',
      ).expect(400);
      expect(await statusOf(req.id)).toBe('PROVIDER_RESPONDED');
      await expect(
        prisma.correction.count({ where: { requestId: req.id } }),
      ).resolves.toBe(0);
    });

    it('allows as many corrections as the request stays flagged and undecided, keeping every version (§15 question 5)', async () => {
      const { req } = await flagged();
      for (let i = 0; i < 3; i++) {
        await correct(req.id).expect(201);
        await pipeline.drain();
        expect(await statusOf(req.id)).toBe('PROVIDER_RESPONDED');
      }
      await expect(
        prisma.document.count({ where: { requestId: req.id, kind: 'ROPA' } }),
      ).resolves.toBe(4);
      await expect(runsOf(req.id)).resolves.toHaveLength(4);
    });
  });

  describe('the re-run', () => {
    it('reads only the corrected RoPA entry and re-runs only the RoPA-dependent checks, reusing the rest', async () => {
      const { req, extraction } = await flagged();
      const form = await prisma.document.findFirstOrThrow({
        where: { requestId: req.id, kind: 'REQUEST_FORM' },
      });
      const before = await currentFindings(req.id);
      const kept = before.filter((f) => REQUESTER_ONLY.includes(f.checkId));
      extraction.read.length = 0;

      await correct(req.id).expect(201);
      await pipeline.drain();

      const [, run] = await runsOf(req.id);
      expect(run).toMatchObject({ trigger: 'CORRECTION', state: 'COMPLETED' });
      expect([...run.onlyChecks].sort()).toEqual(
        [...ROPA_DEPENDENT_CHECKS].sort(),
      );
      expect([...ROPA_DEPENDENT_CHECKS].sort()).toEqual(
        [
          'CD-01',
          'CD-04',
          'FL-06',
          'FL-07',
          'FL-08',
          'FL-09',
          'FL-10',
          'FL-11',
          'FL-12',
          'PC-01',
        ].sort(),
      );

      // The extraction started with the request form's, so only the
      // corrected RoPA entry was read.
      const correction = await prisma.correction.findFirstOrThrow({
        where: { requestId: req.id },
      });
      expect(extraction.read).toEqual([correction.documentId]);
      const saved = (run.stepResults as Record<string, unknown>)[
        EXTRACT_STEP
      ] as ExtractionResult;
      expect(saved.documents.map((d) => d.documentId).sort()).toEqual(
        [form.id, correction.documentId].sort(),
      );

      // The run's findings are the RoPA-dependent checks only; the
      // requester-only findings are the same records as before.
      const fromRun = await prisma.finding.findMany({
        where: { runId: run.id },
      });
      expect(fromRun.map((f) => f.checkId).sort()).toEqual(
        [...ROPA_DEPENDENT_CHECKS].sort(),
      );
      const after = await currentFindings(req.id);
      expect(
        after
          .filter((f) => REQUESTER_ONLY.includes(f.checkId))
          .map((f) => f.id)
          .sort(),
      ).toEqual(kept.map((f) => f.id).sort());
      expect(after).toHaveLength(CHECKS.length);
    });

    it('supersedes the replaced findings and their reasons, which no longer count, and applies the outcome rule again', async () => {
      const { req } = await flagged();
      const firstReasons = await activeReasons(req.id);
      expect(firstReasons).toHaveLength(2);

      // The correction fixes everything: the request is approved by the
      // system.
      useSteps(steps, [standInExtraction().step, ...standInChecks({})]);
      await correct(req.id).expect(201);
      await pipeline.drain();

      expect(await statusOf(req.id)).toBe('APPROVED');
      const decision = await prisma.decision.findUniqueOrThrow({
        where: { requestId: req.id },
      });
      expect(decision).toMatchObject({ madeBy: 'SYSTEM', outcome: 'APPROVED' });
      await expect(activeReasons(req.id)).resolves.toHaveLength(0);
      const superseded = await prisma.flagReason.findMany({
        where: { requestId: req.id, supersededAt: { not: null } },
      });
      expect(superseded.map((r) => r.id).sort()).toEqual(
        firstReasons.map((r) => r.id).sort(),
      );

      // The full report keeps the replaced findings as history.
      const report = decision.report as {
        findings: { checkId: string; superseded: boolean }[];
        run: { trigger: string };
      };
      expect(report.run.trigger).toBe('CORRECTION');
      expect(
        report.findings
          .filter((f) => f.superseded)
          .map((f) => f.checkId)
          .sort(),
      ).toEqual([...ROPA_DEPENDENT_CHECKS].sort());
      expect(report.findings.filter((f) => !f.superseded)).toHaveLength(
        CHECKS.length,
      );
    });

    it('flags the request again when a check still fails, with only the new reasons active', async () => {
      const { req } = await flagged();

      useSteps(steps, [
        standInExtraction().step,
        ...standInChecks({ 'PC-01': 'INCOMPATIBLE' }),
      ]);
      await correct(req.id).expect(201);
      await pipeline.drain();

      expect(await statusOf(req.id)).toBe('PROVIDER_RESPONDED');
      const reasons = await prisma.flagReason.findMany({
        where: { requestId: req.id, supersededAt: null },
        include: { finding: true },
      });
      expect(reasons.map((r) => r.finding?.checkId)).toEqual(['PC-01']);
      const officerCase = await get(
        `/review/requests/${req.id}`,
        cookies.officer,
      ).expect(200);
      expect(officerCase.body.flagged).toBe(true);
    });

    it('keeps an objected request flagged after any correction, with the objection still active', async () => {
      const { req } = await flagged('OBJECTED', {});
      useSteps(steps, [standInExtraction().step, ...standInChecks({})]);
      await correct(req.id).expect(201);
      await pipeline.drain();

      expect(await statusOf(req.id)).toBe('PROVIDER_RESPONDED');
      const reasons = await activeReasons(req.id);
      expect(reasons.map((r) => r.source)).toEqual(['PROVIDER_OBJECTION']);
      await expect(
        prisma.decision.findUnique({ where: { requestId: req.id } }),
      ).resolves.toBeNull();
      const response = await prisma.providerResponse.findUniqueOrThrow({
        where: { requestId: req.id },
      });
      expect(response.position).toBe('OBJECTED');
    });

    it('ends a failed correction run flagged with a pipeline error, never stuck, and a later correction can clear it', async () => {
      const { req } = await flagged();
      useSteps(steps, [
        standInExtraction().step,
        {
          name: 'broken',
          run: () => Promise.reject(new Error('Simulated failure.')),
        },
      ]);
      await correct(req.id).expect(201);
      await pipeline.drain();

      const [, failed] = await runsOf(req.id);
      expect(failed).toMatchObject({ trigger: 'CORRECTION', state: 'FAILED' });
      expect(await statusOf(req.id)).toBe('PROVIDER_RESPONDED');
      const reasons = await activeReasons(req.id);
      expect(reasons.map((r) => r.text)).toContain(PIPELINE_ERROR_TEXT);
      // The earlier findings stand: nothing was superseded.
      await expect(currentFindings(req.id)).resolves.toHaveLength(
        CHECKS.length,
      );

      // The next correction reuses the last completed run and clears the
      // pipeline error with everything else.
      useSteps(steps, [standInExtraction().step, ...standInChecks({})]);
      await correct(req.id).expect(201);
      await pipeline.drain();
      expect(await statusOf(req.id)).toBe('APPROVED');
      await expect(activeReasons(req.id)).resolves.toHaveLength(0);
    });

    it('ends a correction run cut off by a stopped instance flagged, through the sweeper', async () => {
      const { req } = await flagged();
      const held: string[] = [];
      vi.spyOn(pipeline, 'dispatch').mockImplementation((runId: string) => {
        held.push(runId);
        return Promise.resolve();
      });
      await correct(req.id).expect(201);
      vi.restoreAllMocks();
      // The instance stopped with the step claimed and its lease lapsed.
      await prisma.pipelineRun.update({
        where: { id: held[0] },
        data: { state: 'RUNNING', leaseUntil: new Date(Date.now() - 1000) },
      });

      await expect(app.get(PipelineSweeper).sweep()).resolves.toBe(1);
      expect(await statusOf(req.id)).toBe('PROVIDER_RESPONDED');
      const reasons = await activeReasons(req.id);
      expect(reasons.map((r) => r.text)).toContain(PIPELINE_ERROR_TEXT);
    });

    it('runs every check again when there is no completed run to reuse', async () => {
      // The first run failed, so no requester-only finding exists.
      useSteps(steps, [
        {
          name: 'broken',
          run: () => Promise.reject(new Error('Simulated failure.')),
        },
      ]);
      const { request: req } = await createTestRequest(prisma, {
        from: a,
        to: b,
      });
      await respond(req.id).expect(201);
      await pipeline.drain();
      expect(await statusOf(req.id)).toBe('PROVIDER_RESPONDED');

      const extraction = standInExtraction();
      useSteps(steps, [extraction.step, ...standInChecks({})]);
      await correct(req.id).expect(201);
      await pipeline.drain();

      const [, run] = await runsOf(req.id);
      expect(run.onlyChecks).toEqual([]);
      expect(extraction.read).toHaveLength(2);
      expect(await statusOf(req.id)).toBe('APPROVED');
    });
  });

  describe('what each party sees', () => {
    it('during the re-run: the officer and provider see "Under automated review" and the officer cannot decide; A sees no change (§15 question 4)', async () => {
      const { req } = await flagged();
      const requesterBefore = await get(
        `/requests/${req.id}`,
        cookies.a,
      ).expect(200);
      const rowOf = async () =>
        (
          (await get('/requests?direction=sent', cookies.a).expect(200))
            .body as { id: string }[]
        ).find((r) => r.id === req.id);
      const rowBefore = await rowOf();

      const gate = gatedStep();
      useSteps(steps, [gate.step, ...standInChecks(flaggedResults)]);
      await correct(req.id).expect(201);
      await gate.started;

      const provider = await get(`/requests/${req.id}`, cookies.b).expect(200);
      expect(provider.body.status).toBe('UNDER_AUTOMATED_REVIEW');
      expect(provider.body).not.toHaveProperty('flagged');
      const officerCase = await get(
        `/review/requests/${req.id}`,
        cookies.officer,
      ).expect(200);
      expect(officerCase.body).toMatchObject({
        status: 'UNDER_AUTOMATED_REVIEW',
        flagged: false,
      });
      const queue = await get(
        '/review/requests?view=pending',
        cookies.officer,
      ).expect(200);
      expect((queue.body.items as { id: string }[]).map((r) => r.id)).toContain(
        req.id,
      );
      const refused = await decide(req.id).expect(409);
      expect(refused.body).toEqual({ message: CORRECTED_FIRST });

      // The requester's detail and row are exactly as before.
      const requesterDuring = await get(
        `/requests/${req.id}`,
        cookies.a,
      ).expect(200);
      expect(requesterDuring.body).toEqual(requesterBefore.body);
      expect(await rowOf()).toEqual(rowBefore);
      expect(requesterDuring.text).not.toContain('UNDER_AUTOMATED_REVIEW');
      expect(requesterDuring.text).not.toContain('orrect');

      gate.open();
      await pipeline.drain();
      expect(await get(`/requests/${req.id}`, cookies.a)).toMatchObject({
        body: requesterBefore.body,
      });
      expect(await rowOf()).toEqual(rowBefore);
    });

    it('keeps the original RoPA entry on record beside each correction; provider and officer open both, A neither', async () => {
      const { req } = await flagged();
      const original = await prisma.providerResponse.findUniqueOrThrow({
        where: { requestId: req.id },
      });
      await correct(req.id).expect(201);
      await pipeline.drain();

      const provider = await get(`/requests/${req.id}`, cookies.b).expect(200);
      const { providerResponse } = provider.body;
      expect(providerResponse.ropaDocument.id).toBe(original.ropaDocumentId);
      expect(providerResponse.corrections).toHaveLength(1);
      expect(providerResponse.corrections[0]).toMatchObject({
        createdAt: expect.any(String),
        document: { originalName: 'ropa-corrected.pdf' },
      });
      const correctedId = providerResponse.corrections[0].document.id as string;

      const officerCase = await get(
        `/review/requests/${req.id}`,
        cookies.officer,
      ).expect(200);
      expect(officerCase.body.providerResponse).toEqual(providerResponse);

      for (const id of [original.ropaDocumentId, correctedId]) {
        await get(`/requests/${req.id}/documents/${id}`, cookies.b).expect(200);
        await get(
          `/review/requests/${req.id}/documents/${id}`,
          cookies.officer,
        ).expect(200);
        await get(`/requests/${req.id}/documents/${id}`, cookies.a).expect(404);
        await get(`/requests/${req.id}/documents/${id}`, cookies.c).expect(404);
      }
      const requester = await get(`/requests/${req.id}`, cookies.a).expect(200);
      expect(requester.text).not.toContain('ropa-corrected.pdf');
      expect(requester.text).not.toContain('corrections');
    });
  });

  describe('when the provider is offered a correction', () => {
    const offered = async (id: string) =>
      (await get(`/requests/${id}`, cookies.b).expect(200)).body.correctable as
        true | undefined;

    it('offers one for a failed RoPA-dependent check, with or without an objection', async () => {
      const { req } = await flagged('ENDORSED', { 'FL-12': 'NOT_FOUND' });
      expect(await offered(req.id)).toBe(true);
      const { req: objected } = await flagged('OBJECTED', {
        'CD-04': 'INCONSISTENT',
      });
      expect(await offered(objected.id)).toBe(true);
    });

    it('offers one for a pipeline error, which a correction’s run clears', async () => {
      useSteps(steps, [
        {
          name: 'broken',
          run: () => Promise.reject(new Error('Simulated failure.')),
        },
      ]);
      const { request: req } = await createTestRequest(prisma, {
        from: a,
        to: b,
      });
      await respond(req.id).expect(201);
      await pipeline.drain();
      expect(await offered(req.id)).toBe(true);
    });

    it('offers none when only the objection or checks on the requester’s documents flagged it', async () => {
      const { req: objected } = await flagged('OBJECTED', {});
      expect(await offered(objected.id)).toBeUndefined();
      const { req: requesters } = await flagged('ENDORSED', {
        'FL-05': 'NOT_FOUND',
        'CD-03': 'INCONSISTENT',
      });
      expect(await offered(requesters.id)).toBeUndefined();

      const { request: before } = await createTestRequest(prisma, {
        from: a,
        to: b,
      });
      await recordSprint2Response(prisma, {
        requestId: before.id,
        providerUserId: b.dpo.id,
        position: 'OBJECTED',
        objection: OBJECTION,
      });
      expect(await offered(before.id)).toBeUndefined();
    });

    it('stops offering one once the correction leaves only reasons it cannot clear', async () => {
      const { req } = await flagged('ENDORSED', {
        'FL-12': 'NOT_FOUND',
        'FL-05': 'NOT_FOUND',
      });
      expect(await offered(req.id)).toBe(true);

      useSteps(steps, [
        standInExtraction().step,
        ...standInChecks({ 'FL-05': 'NOT_FOUND' }),
      ]);
      await correct(req.id).expect(201);
      await pipeline.drain();
      expect(await statusOf(req.id)).toBe('PROVIDER_RESPONDED');
      expect(await offered(req.id)).toBeUndefined();
    });

    it('offers none mid-run, once decided, or to anyone but the provider', async () => {
      const gate = gatedStep();
      useSteps(steps, [gate.step, ...standInChecks(flaggedResults)]);
      const { request: req } = await createTestRequest(prisma, {
        from: a,
        to: b,
      });
      await respond(req.id).expect(201);
      await gate.started;
      expect(await offered(req.id)).toBeUndefined();
      gate.open();
      await pipeline.drain();
      expect(await offered(req.id)).toBe(true);

      const requester = await get(`/requests/${req.id}`, cookies.a).expect(200);
      expect(requester.body).not.toHaveProperty('correctable');
      const officerCase = await get(
        `/review/requests/${req.id}`,
        cookies.officer,
      ).expect(200);
      expect(officerCase.body).not.toHaveProperty('correctable');

      await decide(req.id).expect(201);
      expect(await offered(req.id)).toBeUndefined();
    });
  });

  describe('an officer deciding while the provider corrects', () => {
    it('records exactly one of the two, and tells the other user', async () => {
      for (let i = 0; i < 3; i++) {
        const { req } = await flagged();
        // A correction that wins keeps the request under automated review
        // until the gate opens, as a real run would for some seconds.
        const gate = gatedStep();
        useSteps(steps, [gate.step, ...standInChecks(flaggedResults)]);
        const [byOfficer, byProvider] = await Promise.all([
          decide(req.id),
          correct(req.id),
        ]);

        const decision = await prisma.decision.findUnique({
          where: { requestId: req.id },
        });
        const corrections = await prisma.correction.count({
          where: { requestId: req.id },
        });
        if (byOfficer.status === 201) {
          expect(byProvider.status).toBe(409);
          expect(byProvider.body).toEqual({ message: CORRECTION_DECIDED });
          expect(decision).not.toBeNull();
          expect(corrections).toBe(0);
          expect(await statusOf(req.id)).toBe('REJECTED');
        } else {
          expect(byOfficer.status).toBe(409);
          expect([CORRECTED_FIRST, ALREADY_DECIDED]).toContain(
            byOfficer.body.message,
          );
          expect(byProvider.status).toBe(201);
          expect(corrections).toBe(1);
          expect(decision).toBeNull();
          expect(await statusOf(req.id)).toBe('UNDER_AUTOMATED_REVIEW');
        }
        gate.open();
        await pipeline.drain();
      }
    });
  });

  describe('the demo case: D2 corrected with D3 (real steps, stand-in model)', () => {
    const D2 = 'D2-incompatible';
    const D3 = 'D3-incompatible-corrected';

    function scriptModel(ropa: DatasetDocument, form: DatasetDocument) {
      model
        .script(EXTRACT_STEP, (call) =>
          answer(
            faithfulAnswer(
              promptOf(call).includes('request form') ? form : ropa,
            ),
          ),
        )
        .script(FIELD_CHECK_STEP, answerWith({}, 'passed'))
        .script(CONSISTENCY_STEP, answerWith({}, 'consistent'))
        .script(PURPOSE_STEP, answerWith({}, 'incompatible'));
    }

    it('makes one extraction call, supersedes the retention finding, keeps the purpose incompatible and the request flagged, and keeps the original RoPA entry', async () => {
      useSteps(steps, [...PIPELINE_STEPS]);
      const d2 = await demoCase(D2);
      const d3 = await demoCase(D3);
      const kind = (doc: { documents: DatasetDocument[] }, k: string) =>
        doc.documents.find((d) => d.kind === k)!;
      scriptModel(kind(d2, 'ROPA'), kind(d2, 'REQUEST_FORM'));

      const submitted = await request(server())
        .post('/api/requests')
        .set('Cookie', cookies.a)
        .field('providingEntityId', b.entity.id)
        .field(
          'title',
          'Worker contact details for a health awareness campaign',
        )
        .attach('requestForm', await demoFile(D2, 'request-form.pdf'), {
          filename: 'request-form.pdf',
          contentType: 'application/pdf',
        })
        .expect(201);
      const id = submitted.body.id as string;
      await request(server())
        .post(`/api/requests/${id}/response`)
        .set('Cookie', cookies.b)
        .field('position', 'ENDORSED')
        .attach('ropaDocument', await demoFile(D2, 'ropa.pdf'), {
          filename: 'ropa.pdf',
          contentType: 'application/pdf',
        })
        .expect(201);
      await pipeline.drain();

      // D2: flagged for FL-12 (no retention period) and PC-01.
      expect(await statusOf(id)).toBe('PROVIDER_RESPONDED');
      const d2Reasons = await prisma.flagReason.findMany({
        where: { requestId: id, supersededAt: null },
        include: { finding: true },
      });
      expect(d2Reasons.map((r) => r.finding?.checkId).sort()).toEqual([
        'FL-12',
        'PC-01',
      ]);
      const d2Findings = await currentFindings(id);
      expect(d2Findings.find((f) => f.checkId === 'FL-12')?.result).toBe(
        'NOT_FOUND',
      );

      // D3: the corrected RoPA entry.
      model.calls.length = 0;
      scriptModel(kind(d3, 'ROPA'), kind(d3, 'REQUEST_FORM'));
      await correct(
        id,
        cookies.b,
        await demoFile(D3, 'ropa-corrected.pdf'),
        'ropa-corrected.pdf',
      ).expect(201);
      await pipeline.drain();

      // One extraction call, for the corrected RoPA entry; no call about a
      // check on the requester's documents alone.
      const extractCalls = model.calls.filter((c) => c.step === EXTRACT_STEP);
      expect(extractCalls).toHaveLength(1);
      expect(promptOf(extractCalls[0])).toContain(
        'record of processing activities',
      );
      for (const call of model.calls.filter((c) => c.step !== EXTRACT_STEP)) {
        for (const checkId of askedChecks(call)) {
          expect(ROPA_DEPENDENT_CHECKS).toContain(checkId);
        }
      }

      // FL-12 now passes; the D2 finding and its reason are superseded.
      const now = await currentFindings(id);
      expect(now.find((f) => f.checkId === 'FL-12')?.result).toBe('PASSED');
      const oldFl12 = d2Findings.find((f) => f.checkId === 'FL-12')!;
      await expect(
        prisma.finding.findUniqueOrThrow({ where: { id: oldFl12.id } }),
      ).resolves.toMatchObject({ supersededAt: expect.any(Date) });
      await expect(
        prisma.flagReason.findUniqueOrThrow({
          where: { findingId: oldFl12.id },
        }),
      ).resolves.toMatchObject({ supersededAt: expect.any(Date) });

      // PC-01 stays incompatible, so the request stays flagged.
      expect(now.find((f) => f.checkId === 'PC-01')?.result).toBe(
        'INCOMPATIBLE',
      );
      const reasons = await prisma.flagReason.findMany({
        where: { requestId: id, supersededAt: null },
        include: { finding: true },
      });
      expect(reasons.map((r) => r.finding?.checkId)).toEqual(['PC-01']);
      expect(await statusOf(id)).toBe('PROVIDER_RESPONDED');
      const officerCase = await get(
        `/review/requests/${id}`,
        cookies.officer,
      ).expect(200);
      expect(officerCase.body.flagged).toBe(true);

      // The original RoPA entry is still on record, beside the correction,
      // and the extraction shown is the corrected one.
      const ropas = await prisma.document.findMany({
        where: { requestId: id, kind: 'ROPA' },
        orderBy: { createdAt: 'asc' },
      });
      expect(ropas.map((d) => d.originalName)).toEqual([
        'ropa.pdf',
        'ropa-corrected.pdf',
      ]);
      expect(
        officerCase.body.extraction.documents.map(
          (d: { documentName: string }) => d.documentName,
        ),
      ).toEqual(['request-form.pdf', 'ropa-corrected.pdf']);
      expect(officerCase.body.report.summary).toBe(
        'Not auto-cleared. 1 check did not pass: PC-01 Purpose compatibility (incompatible).',
      );
    });
  });
});
