import {
  type CheckReport,
  reduceReport,
  type ReportFinding,
} from './check-report.js';
import { CHECKS } from './rule-set.js';

// The requester's reduced report (Sprint 3 spec §3.6, §9.1) is built from
// the full report by listing what may go in.

const SECRET = 'RoPA text the requester must never see';

function finding(
  checkId: string,
  overrides: Partial<ReportFinding> = {},
): ReportFinding {
  const check = CHECKS.find((c) => c.id === checkId)!;
  return {
    checkId,
    checkName: check.name,
    result: checkId.startsWith('PC-') ? 'INCOMPATIBLE' : 'PASSED',
    citation: check.citation,
    ruleSetVersion: '1.1',
    requesterVisible: check.requesterVisible,
    explanation: check.requesterVisible ? `${checkId} explained.` : SECRET,
    evidence: [
      {
        documentId: 'doc',
        documentName: 'ropa.pdf',
        documentKind: 'ROPA',
        field: 'F-P2',
        state: 'found',
        value: SECRET,
        quote: SECRET,
      },
    ],
    superseded: false,
    supersededAt: null,
    createdAt: '2026-11-30T00:00:00.000Z',
    ...overrides,
  };
}

function report(findings: unknown[]): CheckReport {
  return {
    run: {
      id: 'run',
      trigger: 'CORRECTION',
      ruleSetVersion: '1.1',
      models: [{ step: 'extract', model: 'claude-haiku-5-5' }],
      endedAt: null,
    },
    outcome: 'REJECTED',
    findings: findings as ReportFinding[],
    summary: `Not auto-cleared. ${SECRET}`,
    generatedAt: '2026-11-30T00:00:00.000Z',
  };
}

describe('reduceReport', () => {
  it('keeps only the current checks on the requester’s own documents, with their result, clause and explanation', () => {
    const reduced = reduceReport(
      report(CHECKS.map((c) => finding(c.id))),
      'REJECTED',
    );

    expect(reduced.outcome).toBe('REJECTED');
    expect(reduced.findings.map((f) => f.checkId)).toEqual([
      'FL-01',
      'FL-02',
      'FL-03',
      'FL-04',
      'FL-05',
      'CD-02',
      'CD-03',
      'CD-05',
    ]);
    expect(reduced.findings[0]).toEqual({
      checkId: 'FL-01',
      checkName: 'Request purpose',
      result: 'PASSED',
      citation: 'IR Art 21(1)',
      ruleSetVersion: '1.1',
      explanation: 'FL-01 explained.',
    });
    expect(Object.keys(reduced).sort()).toEqual(['findings', 'outcome']);
  });

  it('leaves out the run, the summary, every piece of evidence and every RoPA check', () => {
    const text = JSON.stringify(
      reduceReport(report(CHECKS.map((c) => finding(c.id))), 'APPROVED'),
    );
    for (const hidden of [
      SECRET,
      'CORRECTION',
      'Not auto-cleared',
      'evidence',
      'ropa.pdf',
      'superseded',
      'requesterVisible',
      'run',
      'FL-06',
      'FL-12',
      'CD-01',
      'CD-04',
      'PC-01',
    ]) {
      expect(text).not.toContain(hidden);
    }
  });

  it('leaves out superseded findings, so it cannot show that a check ran again', () => {
    const reduced = reduceReport(
      report([
        finding('FL-05'),
        finding('FL-05', {
          result: 'NOT_FOUND',
          superseded: true,
          supersededAt: '2026-11-30T00:00:00.000Z',
        }),
      ]),
      'APPROVED',
    );
    expect(reduced.findings).toHaveLength(1);
    expect(reduced.findings[0].result).toBe('PASSED');
  });

  it('never trusts a stored flag alone: a RoPA check stored as visible stays out', () => {
    const reduced = reduceReport(
      report([finding('PC-01', { requesterVisible: true })]),
      'APPROVED',
    );
    expect(reduced.findings).toEqual([]);
  });

  it('skips malformed entries and survives a report with no findings', () => {
    expect(
      reduceReport(
        report([
          null,
          'FL-01',
          { checkId: 'FL-01', requesterVisible: true },
          finding('FL-02', { result: 'SHARED' as never }),
        ]),
        'APPROVED',
      ).findings,
    ).toEqual([]);
    expect(
      reduceReport(
        { findings: undefined } as unknown as CheckReport,
        'APPROVED',
      ),
    ).toEqual({ outcome: 'APPROVED', findings: [] });
  });
});
