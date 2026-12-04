// Direct tests of the call-lifecycle rules in sim/: the circuit breaker state machine and retry
// decisions. Whole-run behaviour is pinned by golden.test.ts.

import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { admitThroughBreaker, recordBreakerOutcome } from './sim/breaker';
import { backoffDelayMs, earnRetryTokens, planRetry } from './sim/retry';
import { newBreaker } from './sim/state';
import type { BreakerPolicy, RetryPolicy } from './types';

const breakerPolicy: BreakerPolicy = { enabled: true, errorThreshold: 0.5, windowMs: 1000, openMs: 500, minRequests: 4 };

/** A breaker tripped open at t = 0 (4 failures out of 4). */
function trippedBreaker() {
  const br = newBreaker();
  for (let id = 1; id <= 4; id++) {
    expect(admitThroughBreaker(br, breakerPolicy, 0, id)).toBe(true);
    recordBreakerOutcome(br, breakerPolicy, 0, id, false);
  }
  expect(br.state).toBe('open');
  return br;
}

describe('circuit breaker', () => {
  it('stays closed below minRequests, then opens at the error threshold', () => {
    const br = newBreaker();
    for (let id = 1; id <= 3; id++) recordBreakerOutcome(br, breakerPolicy, 10, id, false);
    expect(br.state).toBe('closed');
    recordBreakerOutcome(br, breakerPolicy, 10, 4, true); // 3 of 4 failed: 75% >= 50%
    expect(br.state).toBe('open');
    expect(br.openUntil).toBe(510);
  });

  it('starts a new window once windowMs has passed', () => {
    const br = newBreaker();
    for (let id = 1; id <= 3; id++) recordBreakerOutcome(br, breakerPolicy, 0, id, false);
    recordBreakerOutcome(br, breakerPolicy, 1001, 4, false); // old failures no longer count
    expect(br.state).toBe('closed');
    expect(br.total).toBe(1);
  });

  it('rejects locally while open, then lets exactly one probe through when half-open', () => {
    const br = trippedBreaker();
    expect(admitThroughBreaker(br, breakerPolicy, 499, 10)).toBe(false);
    expect(admitThroughBreaker(br, breakerPolicy, 500, 11)).toBe(true); // open period over: the probe
    expect(br.state).toBe('half');
    expect(br.probeAtt).toBe(11);
    expect(admitThroughBreaker(br, breakerPolicy, 501, 12)).toBe(false); // probe already out
  });

  it('closes when the probe succeeds and reopens when it fails', () => {
    const ok = trippedBreaker();
    admitThroughBreaker(ok, breakerPolicy, 600, 20);
    recordBreakerOutcome(ok, breakerPolicy, 610, 20, true);
    expect(ok.state).toBe('closed');
    expect(ok.total).toBe(0);

    const bad = trippedBreaker();
    admitThroughBreaker(bad, breakerPolicy, 600, 20);
    recordBreakerOutcome(bad, breakerPolicy, 610, 20, false);
    expect(bad.state).toBe('open');
    expect(bad.openUntil).toBe(1110);
  });

  it('in half-open, ignores late replies to attempts sent before the probe', () => {
    const br = trippedBreaker();
    admitThroughBreaker(br, breakerPolicy, 600, 20);
    recordBreakerOutcome(br, breakerPolicy, 605, 3, true); // a reply to an old attempt
    expect(br.state).toBe('half');
    recordBreakerOutcome(br, breakerPolicy, 606, 20, false);
    expect(br.state).toBe('open');
  });

  it('does nothing when disabled', () => {
    const br = newBreaker();
    const off = { ...breakerPolicy, enabled: false };
    for (let id = 1; id <= 10; id++) {
      expect(admitThroughBreaker(br, off, 0, id)).toBe(true);
      recordBreakerOutcome(br, off, 0, id, false);
    }
    expect(br).toEqual(newBreaker());
  });
});

const retryPolicy = (over: Partial<RetryPolicy> = {}): RetryPolicy => ({ maxRetries: 3, backoff: 'exponential', baseMs: 100, maxMs: 1000, jitter: 'none', budgetPct: 0, ...over });
const noRandom = () => { throw new Error('random() must not be drawn'); };

describe('retry decisions', () => {
  it('retries only 429 and 5xx, up to maxRetries', () => {
    const p = retryPolicy();
    const budget = { retryTokens: 0 };
    expect(planRetry(p, 404, 1, budget, noRandom)).toBeNull();
    for (const status of [429, 500, 502, 503, 504]) expect(planRetry(p, status, 1, budget, noRandom)).toBe(100);
    expect(planRetry(p, 503, 3, budget, noRandom)).toBe(400);
    expect(planRetry(p, 503, 4, budget, noRandom)).toBeNull(); // 3 retries already made
  });

  it('exponential backoff doubles per attempt and stops at maxMs; none waits 0', () => {
    expect([1, 2, 3, 4, 5].map((n) => backoffDelayMs(retryPolicy(), n, noRandom))).toEqual([100, 200, 400, 800, 1000]);
    expect(backoffDelayMs(retryPolicy({ backoff: 'none' }), 3, noRandom)).toBe(0);
  });

  it('full jitter scales the delay by one random draw', () => {
    let draws = 0;
    const delay = backoffDelayMs(retryPolicy({ jitter: 'full' }), 2, () => { draws++; return 0.25; });
    expect(delay).toBe(50);
    expect(draws).toBe(1);
  });

  it('a retry budget earns budgetPct/100 tokens per call, caps at 100, and each retry spends one', () => {
    const p = retryPolicy({ budgetPct: 50 });
    const budget = { retryTokens: 0 };
    expect(planRetry(p, 503, 1, budget, noRandom)).toBeNull(); // no token yet
    earnRetryTokens(budget, p);
    earnRetryTokens(budget, p);
    expect(budget.retryTokens).toBe(1);
    expect(planRetry(p, 503, 1, budget, noRandom)).toBe(100);
    expect(budget.retryTokens).toBe(0);
    const full = { retryTokens: 99.9 };
    earnRetryTokens(full, p);
    expect(full.retryTokens).toBe(100);
  });

  it('without a budget, tokens are neither earned nor needed', () => {
    const budget = { retryTokens: 0 };
    earnRetryTokens(budget, retryPolicy());
    expect(budget.retryTokens).toBe(0);
    expect(planRetry(retryPolicy(), 503, 1, budget, noRandom)).toBe(100);
  });

  it('property: backoff never decreases with attempts and never exceeds maxMs', () => {
    fc.assert(fc.property(
      fc.integer({ min: 0, max: 10_000 }), fc.integer({ min: 0, max: 60_000 }), fc.integer({ min: 1, max: 30 }),
      (baseMs, maxMs, attempts) => {
        const p = retryPolicy({ baseMs, maxMs });
        const a = backoffDelayMs(p, attempts, noRandom);
        const b = backoffDelayMs(p, attempts + 1, noRandom);
        return a <= b && b <= Math.max(maxMs, 0);
      },
    ));
  });
});
