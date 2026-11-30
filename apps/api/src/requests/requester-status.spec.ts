import { requesterRun, requesterStatus } from './requester-status.js';

// What the requester is told (Sprint 3 spec §2.7, §3.1, §15 question 4).

const response = { trigger: 'RESPONSE' as const };
const correction = { trigger: 'CORRECTION' as const };

describe('requesterStatus', () => {
  it('shows the first run as under automated review', () => {
    expect(requesterStatus('UNDER_AUTOMATED_REVIEW', 0, [response])).toEqual({
      status: 'UNDER_AUTOMATED_REVIEW',
      underReview: false,
    });
  });

  it('keeps "Under review" while a correction runs again, so nothing changes for the requester', () => {
    expect(
      requesterStatus('UNDER_AUTOMATED_REVIEW', 1, [correction, response]),
    ).toEqual({ status: 'PROVIDER_RESPONDED', underReview: true });
    expect(requesterStatus('PROVIDER_RESPONDED', 1, [response])).toEqual({
      status: 'PROVIDER_RESPONDED',
      underReview: true,
    });
  });

  it('keeps "Responded" for a request flagged before Sprint 3, with no run', () => {
    expect(requesterStatus('PROVIDER_RESPONDED', 1, [])).toEqual({
      status: 'PROVIDER_RESPONDED',
      underReview: false,
    });
  });

  it('shows an outcome as it is, after a correction too', () => {
    expect(requesterStatus('APPROVED', 0, [correction, response])).toEqual({
      status: 'APPROVED',
      underReview: false,
    });
  });
});

describe('requesterRun', () => {
  it('is the response’s run, never a correction’s', () => {
    const first = { ...response, endedAt: 1 };
    expect(requesterRun([{ ...correction, endedAt: 2 }, first])).toBe(first);
    expect(requesterRun([])).toBeNull();
  });
});
