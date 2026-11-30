import type { PipelineContext } from './pipeline-steps.js';

// Whether this run performs the check: every check, unless the run is
// limited to some (a correction's run performs only the RoPA-dependent
// checks, Sprint 3 spec §10). Kept apart from pipeline-steps.ts, which
// imports the check steps, so the steps can import it without a cycle.
export function runsCheck(
  ctx: Pick<PipelineContext, 'checks'>,
  checkId: string,
): boolean {
  return !ctx.checks || ctx.checks.has(checkId);
}
