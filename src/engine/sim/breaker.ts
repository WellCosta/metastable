// Circuit breaker on the caller side of an edge. The whole state machine lives here:
//
//   closed --(error rate >= threshold over the window, with at least minRequests)--> open
//   open   --(openMs elapsed, checked when the next attempt is sent)--------------> half-open
//   half   --(the single probe succeeds)--> closed        --(the probe fails)--> open
//
// Two rules callers cannot break:
// - In half-open only the probe's outcome counts; late replies to older attempts are ignored.
// - An attempt rejected by the breaker itself never reaches the downstream, so it must not be
//   recorded (`recordBreakerOutcome` is only for attempts that `admitThroughBreaker` let through).

import type { Breaker } from './state';
import type { BreakerPolicy } from '../types';

/**
 * Decide whether an attempt may be sent. Returns false when the breaker rejects it locally
 * (open, or half-open with its probe already out). When half-open, the admitted attempt becomes
 * the probe. Always true when the breaker is disabled.
 */
export function admitThroughBreaker(br: Breaker, policy: BreakerPolicy, now: number, attemptId: number): boolean {
  if (!policy.enabled) return true;
  if (br.state === 'open' && now >= br.openUntil) { br.state = 'half'; br.probe = false; br.probeAtt = -1; }
  if (br.state === 'open' || (br.state === 'half' && br.probe)) return false;
  if (br.state === 'half') { br.probe = true; br.probeAtt = attemptId; }
  return true;
}

/** Record the outcome of an attempt the breaker admitted. */
export function recordBreakerOutcome(br: Breaker, policy: BreakerPolicy, now: number, attemptId: number, ok: boolean) {
  if (!policy.enabled) return;
  if (br.state === 'half') {
    if (attemptId !== br.probeAtt) return;
    br.probeAtt = -1;
    if (ok) { br.state = 'closed'; br.total = 0; br.fails = 0; br.winStart = now; }
    else { br.state = 'open'; br.openUntil = now + policy.openMs; }
    br.probe = false;
    return;
  }
  if (now - br.winStart > policy.windowMs) { br.winStart = now; br.total = 0; br.fails = 0; }
  br.total++;
  if (!ok) br.fails++;
  if (br.state === 'closed' && br.total >= policy.minRequests && br.fails / br.total >= policy.errorThreshold) {
    br.state = 'open';
    br.openUntil = now + policy.openMs;
  }
}
