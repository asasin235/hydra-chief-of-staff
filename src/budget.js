/**
 * budget.js — Tier-based spend guard with a circuit breaker.
 *
 * A shared monthly ceiling protects against runaway cost. Agents are gated by
 * their registry tier so that, as spend climbs, optional work is shed before
 * critical work:
 *
 *   tier 1 (critical)  — may run up to 100% of budget
 *   tier 2 (important) — paused once utilisation passes 80%
 *   tier 3 (optional)  — paused once utilisation passes 60%
 *
 * A consecutive-failure circuit breaker pauses everything briefly after repeated
 * errors. State here is in-memory for the showcase; a production version would
 * persist spend per billing period.
 */
import { AGENTS } from './registry.js';

// Indicative blended price per 1K tokens (USD). Real routing would price per model.
const PRICE_PER_1K = 0.003;

const TIER_PAUSE_THRESHOLD = { 1: 1.0, 2: 0.8, 3: 0.6 };

export class BudgetGuard {
  /**
   * @param {Object} [opts]
   * @param {number} [opts.monthlyBudgetUsd]
   * @param {(msg:string,meta?:object)=>void} [opts.log]
   */
  constructor({ monthlyBudgetUsd = Number(process.env.MONTHLY_BUDGET_USD || 100), log = () => {} } = {}) {
    this.monthlyBudgetUsd = monthlyBudgetUsd;
    this.log = log;
    this.spentUsd = 0;
    this._failures = 0;
    this._breakerOpenUntil = 0;
  }

  get utilisation() {
    return this.monthlyBudgetUsd > 0 ? this.spentUsd / this.monthlyBudgetUsd : 1;
  }

  /**
   * May this agent spend roughly `estimatedTokens` more?
   * @param {string} agentName
   * @param {number} estimatedTokens
   * @returns {boolean}
   */
  canSpend(agentName, estimatedTokens = 0) {
    if (Date.now() < this._breakerOpenUntil) return false; // breaker open
    const tier = AGENTS[agentName]?.tier ?? 3;
    const projected = (this.spentUsd + (estimatedTokens / 1000) * PRICE_PER_1K) / this.monthlyBudgetUsd;
    return projected <= TIER_PAUSE_THRESHOLD[tier];
  }

  /**
   * Record actual spend after a run.
   */
  record(agentName, inputTokens = 0, outputTokens = 0) {
    const cost = ((inputTokens + outputTokens) / 1000) * PRICE_PER_1K;
    this.spentUsd += cost;
    this._failures = 0; // a success resets the breaker
    return cost;
  }

  /** Report a failure; trip the breaker after 5 consecutive failures. */
  recordFailure() {
    this._failures += 1;
    if (this._failures >= 5) {
      this._breakerOpenUntil = Date.now() + 60_000; // cool off for 60s
      this.log('circuit breaker opened', { failures: this._failures });
    }
  }

  summary() {
    return {
      spentUsd: Number(this.spentUsd.toFixed(4)),
      budgetUsd: this.monthlyBudgetUsd,
      utilisation: Number(this.utilisation.toFixed(3)),
      breakerOpen: Date.now() < this._breakerOpenUntil,
    };
  }
}
