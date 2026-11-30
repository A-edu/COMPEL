import type { PipelineRunTrigger, RequestStatus } from '@prisma/client';
import { isFlagged } from './flag-reasons.js';

// What the requester is told of a request's status (Sprint 3 spec §2.7,
// §3.1; §15 question 4; AGENTS.md -> Access rules 3). The one rule the
// requester's detail and its requests list both use.

export interface RequesterStatus {
  status: RequestStatus;
  // The request went through the pipeline, was not auto-cleared and is
  // undecided. Says nothing about why.
  underReview: boolean;
}

// `runs` are the request's pipeline runs, newest first.
//
// - While a correction's run is in progress the requester keeps seeing
//   "Under review", as it did before the correction: the stored status
//   (UNDER_AUTOMATED_REVIEW) is never sent, so nothing reveals that a
//   correction happened.
// - A request flagged before Sprint 3 has no run and keeps "Responded".
export function requesterStatus(
  status: RequestStatus,
  activeReasons: number,
  runs: readonly { trigger: PipelineRunTrigger }[],
): RequesterStatus {
  if (
    status === 'UNDER_AUTOMATED_REVIEW' &&
    runs[0]?.trigger === 'CORRECTION'
  ) {
    return { status: 'PROVIDER_RESPONDED', underReview: true };
  }
  return {
    status,
    underReview:
      status === 'PROVIDER_RESPONDED' &&
      runs.length > 0 &&
      isFlagged(status, activeReasons),
  };
}

// The run the requester's Updated date follows: the one the provider's
// response started. A correction's run never moves it.
export function requesterRun<T extends { trigger: PipelineRunTrigger }>(
  runs: readonly T[],
): T | null {
  return runs.find((run) => run.trigger === 'RESPONSE') ?? null;
}
