// Retry decisions for a failed attempt: which statuses retry, how long to wait, and the retry
// budget (retries allowed as a percentage of new calls, tracked per calling node).

import type { RetryPolicy } from '../types';

const RETRYABLE_STATUSES = new Set([429, 500, 502, 503, 504]);
const MAX_RETRY_TOKENS = 100;

/** The part of a node's runtime that holds its retry budget. */
export interface RetryBudget {
  retryTokens: number;
}

/** A new call earns its caller `budgetPct / 100` retry tokens, up to 100. No-op without a budget. */
export function earnRetryTokens(budget: RetryBudget, policy: RetryPolicy) {
  if (policy.budgetPct > 0) budget.retryTokens = Math.min(MAX_RETRY_TOKENS, budget.retryTokens + policy.budgetPct / 100);
}

/**
 * Decide whether a failed attempt is retried. `attemptsMade` includes the attempt that just failed.
 * Returns the delay in ms before the next attempt, or null to give up. When it retries, it spends
 * one budget token (if a budget is set) and draws from `random` only for full jitter.
 */
export function planRetry(policy: RetryPolicy, status: number, attemptsMade: number, budget: RetryBudget, random: () => number): number | null {
  const withinBudget = policy.budgetPct <= 0 || budget.retryTokens >= 1;
  if (!RETRYABLE_STATUSES.has(status) || attemptsMade > policy.maxRetries || !withinBudget) return null;
  if (policy.budgetPct > 0) budget.retryTokens -= 1;
  return backoffDelayMs(policy, attemptsMade, random);
}

/** Wait before attempt `attemptsMade + 1`: 0, or baseMs doubled per earlier retry up to maxMs; full jitter scales it by random(). */
export function backoffDelayMs(policy: RetryPolicy, attemptsMade: number, random: () => number): number {
  let delay = 0;
  if (policy.backoff === 'exponential') {
    delay = policy.baseMs;
    for (let i = 1; i < attemptsMade; i++) delay *= 2;
    delay = Math.min(policy.maxMs, delay);
  }
  if (policy.jitter === 'full') delay = random() * delay;
  return delay;
}
