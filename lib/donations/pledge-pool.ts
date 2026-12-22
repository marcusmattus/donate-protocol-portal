/**
 * The pledge pool — charity-bound money that has not settled yet.
 *
 * ## Why this module exists
 *
 * The donation ledger records donations that have happened. It has exactly two
 * shapes: a settled record, and a `deferred` one held back by the dust floor.
 * Neither can express the thing this module is for: an amount that is
 * *earmarked for a charity and still at risk*.
 *
 * That state is what compounding needs. The product idea is that profit skimmed
 * for a charity can be put back into another trade to grow the eventual gift —
 * a "donation bag" that rides along. Without a distinct state, the only way to
 * build that would be to record a donation and then claw it back when the
 * re-stake loses, which `donation_is_final` forbids outright.
 *
 * So the pool adds the missing state rather than weakening the invariant:
 *
 *   pledged  → committed from profit, still at risk, may be re-staked
 *   locked   → withdrawn from trading, irrevocable, awaiting transfer
 *   settled  → transferred; `donation_is_final` governs from here
 *
 * Transitions only ever run pledged → locked → settled. Nothing returns to a
 * previous state, so a settled donation is never reversed and a locked one is
 * never put back at risk.
 *
 * ## What makes risking it defensible
 *
 * `managed_principal_never_donated` already restricts donatable money to yield
 * and realized trading profit. The pool inherits that restriction in its type:
 * `PledgeSource` cannot be `managed_principal`, and cannot be `gift` either —
 * a gift is someone's own money, and nobody's gift should be gambled on a trade
 * they did not ask for. The consequence is structural rather than configured: a
 * re-stake that loses can only ever lose money that was upside in the first
 * place. The donor's principal is unreachable from here by construction, not by
 * a flag someone could flip.
 *
 * The second guard is that a re-stake can never lose more than the amount
 * staked. No leverage is applied to charity-bound money, so a bag can shrink to
 * zero but can never go negative and never reach beyond itself.
 *
 * ## The honesty rule
 *
 * A `pledged` amount is not a donation and must never be presented as one. It
 * is not added to a donation total, not shown to a charity as received, and not
 * counted toward the daily cap — the cap exists to bound what actually leaves,
 * and an amount that may yet evaporate has not left. `donatedTotals` below
 * returns the three states separately for exactly this reason: a caller that
 * wants "how much has this user given" cannot get it without saying which
 * question it is asking.
 *
 * Pure by design: no I/O, no clock beyond an injected `now`, no randomness.
 * Trade outcomes arrive as data from the caller, so a pool state is
 * reproducible from the audit ledger and renders identically on server and
 * client.
 */

import type { DonationSource } from "@/lib/rules/trading-donation"

/**
 * Where a pledge's money came from.
 *
 * Deliberately narrower than `DonationSource`. `managed_principal` is excluded
 * by the invariant of the same name; `gift` is excluded because a gift is the
 * donor's own money rather than upside, and risking it on a trade is not
 * something a gift implies consent to.
 */
export type PledgeSource = Extract<DonationSource, "yield" | "realized_profit">

export type PledgeState = "pledged" | "locked" | "settled"

export interface Pledge {
  id: string
  userId: string
  charityId: string
  /** Current value, after every re-stake applied so far. */
  amountUsd: number
  /** What it was worth when first pledged, so compounding is legible. */
  originalAmountUsd: number
  source: PledgeSource
  state: PledgeState
  /** The trade whose profit funded this pledge. */
  originTradeId: string
  /** How many times it has been put back at risk. */
  restakeCount: number
  /** Net result of all re-stakes so far. Negative means the bag has shrunk. */
  restakeNetUsd: number
  /** Amount currently staked in an open re-stake, if any. */
  atRiskUsd: number
  createdAt: number
  lockedAt: number | null
  settledAt: number | null
  correlationId: string
}

/** A refusal or a caveat, in the same shape the rulebook uses. */
export interface PledgeViolation {
  code: string
  detail: string
  /** `invariant` cannot be configured away; `policy` is the user's own dial. */
  origin: "invariant" | "policy"
  severity: "block" | "note"
}

// ── Funding ──────────────────────────────────────────────────────────

export interface FundPledgeInput {
  id: string
  userId: string
  charityId: string
  amountUsd: number
  source: PledgeSource
  originTradeId: string
  correlationId: string
  now: number
}

export interface FundPledgeResult {
  pledge: Pledge | null
  violations: PledgeViolation[]
}

/**
 * Open a pledge from realized profit or yield.
 *
 * Returns `pledge: null` with the reason when it refuses, rather than throwing,
 * so a caller can render the refusal instead of handling an exception.
 */
export function fundPledge(input: FundPledgeInput): FundPledgeResult {
  const violations: PledgeViolation[] = []

  // Belt and braces: the type already excludes these, but the value can arrive
  // from a request body that TypeScript never sees.
  if ((input.source as DonationSource) === "managed_principal") {
    violations.push({
      code: "managed_principal_never_donated",
      detail: "Principal under management cannot fund a pledge, at any size, under any policy.",
      origin: "invariant",
      severity: "block",
    })
  }
  if ((input.source as DonationSource) === "gift") {
    violations.push({
      code: "gift_is_not_stakeable",
      detail:
        "A gift is the donor's own money rather than upside. It is donated directly and never enters the pool, because giving does not imply consent to risk it on a trade.",
      origin: "invariant",
      severity: "block",
    })
  }
  if (!(input.amountUsd > 0)) {
    violations.push({
      code: "pledge_must_be_positive",
      detail: `A pledge must be greater than zero; got ${input.amountUsd}.`,
      origin: "invariant",
      severity: "block",
    })
  }

  if (violations.some((v) => v.severity === "block")) {
    return { pledge: null, violations }
  }

  return {
    pledge: {
      id: input.id,
      userId: input.userId,
      charityId: input.charityId,
      amountUsd: input.amountUsd,
      originalAmountUsd: input.amountUsd,
      source: input.source,
      state: "pledged",
      originTradeId: input.originTradeId,
      restakeCount: 0,
      restakeNetUsd: 0,
      atRiskUsd: 0,
      createdAt: input.now,
      lockedAt: null,
      settledAt: null,
      correlationId: input.correlationId,
    },
    violations,
  }
}

// ── Re-staking ───────────────────────────────────────────────────────

/** The dials a user controls over re-staking. Clamped by the rulebook. */
export interface RestakePolicy {
  /** Off by default, in the spirit of `paper_first`. */
  allowPledgeRestake: boolean
  /** How many times one bag may ride. 0 disables re-staking outright. */
  maxRestakeCount: number
  /** Share of a bag that may be at risk in one re-stake, 1–100. */
  maxPledgeAtRiskPct: number
}

export const RESTAKE_POLICY_BOUNDS = {
  maxRestakeCount: { min: 0, max: 10 },
  maxPledgeAtRiskPct: { min: 1, max: 100 },
} as const

/** The strictest setting, and therefore the default. */
export const DEFAULT_RESTAKE_POLICY: RestakePolicy = {
  allowPledgeRestake: false,
  maxRestakeCount: 0,
  maxPledgeAtRiskPct: 25,
}

export interface RestakeRequest {
  pledge: Pledge
  /** How much of the bag to put at risk. */
  stakeUsd: number
  policy: RestakePolicy
}

export interface RestakeVerdict {
  allowed: boolean
  /** What may actually be staked, after clamping. */
  approvedStakeUsd: number
  violations: PledgeViolation[]
}

/**
 * Decide whether a bag may ride again, and for how much.
 *
 * Over-sized stakes are clamped with a note rather than refused — unlike a wide
 * quote on a trade, a smaller stake is the same action at a safer size, so
 * there is nothing misleading about reducing it. A wrong *state*, by contrast,
 * is always a block: there is no safe version of re-staking settled money.
 */
export function evaluateRestake(req: RestakeRequest): RestakeVerdict {
  const { pledge, policy } = req
  const violations: PledgeViolation[] = []

  if (pledge.state !== "pledged") {
    violations.push({
      code:
        pledge.state === "settled"
          ? "donation_is_final"
          : "locked_pledge_is_not_at_risk",
      detail:
        pledge.state === "settled"
          ? "This donation has settled with the charity. It cannot be recalled into a trade."
          : "This pledge has been locked for the charity. Locking is the point at which it stops being at risk.",
      origin: "invariant",
      severity: "block",
    })
  }

  if (pledge.atRiskUsd > 0) {
    violations.push({
      code: "one_restake_at_a_time",
      detail: `${fmt(pledge.atRiskUsd)} of this bag is already riding on an open trade. Settle that outcome first.`,
      origin: "invariant",
      severity: "block",
    })
  }

  if (!policy.allowPledgeRestake) {
    violations.push({
      code: "restake_not_enabled",
      detail: "Re-staking is off in your rules. Turn it on to let a bag ride.",
      origin: "policy",
      severity: "block",
    })
  }

  if (pledge.restakeCount >= policy.maxRestakeCount) {
    violations.push({
      code: "restake_limit_reached",
      detail:
        policy.maxRestakeCount === 0
          ? "Your rules allow no re-stakes."
          : `This bag has already ridden ${pledge.restakeCount} time(s); your limit is ${policy.maxRestakeCount}.`,
      origin: "policy",
      severity: "block",
    })
  }

  const ceiling = (pledge.amountUsd * clampPct(policy.maxPledgeAtRiskPct)) / 100
  let approvedStakeUsd = Math.min(Math.max(req.stakeUsd, 0), ceiling)

  if (req.stakeUsd > ceiling) {
    violations.push({
      code: "stake_clamped_to_policy",
      detail: `Staking ${fmt(req.stakeUsd)} exceeds your ${clampPct(policy.maxPledgeAtRiskPct)}% at-risk limit; reduced to ${fmt(ceiling)}.`,
      origin: "policy",
      severity: "note",
    })
  }
  if (req.stakeUsd > pledge.amountUsd) {
    violations.push({
      code: "no_leverage_on_charity_money",
      detail: `A bag can only ever stake what it holds (${fmt(pledge.amountUsd)}). Charity-bound money is never leveraged.`,
      origin: "invariant",
      severity: "note",
    })
  }

  const blocked = violations.some((v) => v.severity === "block")
  if (blocked) approvedStakeUsd = 0

  return { allowed: !blocked && approvedStakeUsd > 0, approvedStakeUsd, violations }
}

/** Mark the approved stake as riding. Pure: returns a new pledge. */
export function openRestake(pledge: Pledge, approvedStakeUsd: number): Pledge {
  return { ...pledge, atRiskUsd: approvedStakeUsd }
}

export interface RestakeOutcome {
  /** What was staked, echoed so the result is self-describing in the ledger. */
  stakedUsd: number
  /** Result on the staked portion. Negative is a loss. */
  pnlUsd: number
}

export interface RestakeSettlement {
  pledge: Pledge
  violations: PledgeViolation[]
}

/**
 * Apply a trade result to a riding bag.
 *
 * A loss larger than the stake is clamped rather than honoured: that would be
 * leverage on charity money, which no policy may grant. The clamp is reported
 * so a caller never silently absorbs an impossible outcome — if it fires, the
 * caller's own P&L maths is wrong and should be fixed rather than tolerated.
 */
export function settleRestake(pledge: Pledge, outcome: RestakeOutcome): RestakeSettlement {
  const violations: PledgeViolation[] = []

  if (pledge.state !== "pledged") {
    return {
      pledge,
      violations: [
        {
          code: "only_a_pledged_bag_rides",
          detail: `A ${pledge.state} pledge has no open stake to settle.`,
          origin: "invariant",
          severity: "block",
        },
      ],
    }
  }

  let pnl = outcome.pnlUsd
  if (pnl < -outcome.stakedUsd) {
    violations.push({
      code: "loss_capped_at_stake",
      detail: `A loss of ${fmt(-pnl)} exceeds the ${fmt(outcome.stakedUsd)} staked. Capped at the stake — charity money is never leveraged.`,
      origin: "invariant",
      severity: "note",
    })
    pnl = -outcome.stakedUsd
  }

  const amountUsd = round2(Math.max(pledge.amountUsd + pnl, 0))

  return {
    pledge: {
      ...pledge,
      amountUsd,
      restakeCount: pledge.restakeCount + 1,
      restakeNetUsd: round2(pledge.restakeNetUsd + pnl),
      atRiskUsd: 0,
    },
    violations,
  }
}

// ── Locking and settling ─────────────────────────────────────────────

/**
 * Take a bag out of trading. This is the one-way door: after it, the amount is
 * the charity's and no policy can put it back at risk.
 */
export function lockPledge(pledge: Pledge, now: number): PledgeSettlementResult {
  if (pledge.state !== "pledged") {
    return {
      pledge,
      violations: [
        {
          code: "already_past_pledged",
          detail: `This pledge is ${pledge.state}; only a pledged bag can be locked.`,
          origin: "invariant",
          severity: "block",
        },
      ],
    }
  }
  if (pledge.atRiskUsd > 0) {
    return {
      pledge,
      violations: [
        {
          code: "cannot_lock_while_riding",
          detail: `${fmt(pledge.atRiskUsd)} is still on an open trade. Settle the outcome, then lock.`,
          origin: "invariant",
          severity: "block",
        },
      ],
    }
  }
  return { pledge: { ...pledge, state: "locked", lockedAt: now }, violations: [] }
}

export interface PledgeSettlementResult {
  pledge: Pledge
  violations: PledgeViolation[]
}

/** Record that a locked pledge has reached the charity. */
export function settlePledge(pledge: Pledge, now: number): PledgeSettlementResult {
  if (pledge.state !== "locked") {
    return {
      pledge,
      violations: [
        {
          code: "settle_requires_lock",
          detail:
            pledge.state === "pledged"
              ? "A pledge is locked before it settles, so that the amount transferred is the amount that stopped being at risk."
              : "This pledge has already settled.",
          origin: "invariant",
          severity: "block",
        },
      ],
    }
  }
  return { pledge: { ...pledge, state: "settled", settledAt: now }, violations: [] }
}

// ── Reading the pool ─────────────────────────────────────────────────

export interface PledgeTotals {
  /** Earmarked but still at risk. NOT donated. Never show this as given. */
  pledgedUsd: number
  /** Out of trading, irrevocable, not yet transferred. */
  lockedUsd: number
  /** Actually transferred. This is the only one that means "donated". */
  settledUsd: number
  /** Riding on an open trade right now, a subset of `pledgedUsd`. */
  atRiskUsd: number
  /** What re-staking has added or removed across the whole pool. */
  compoundedUsd: number
}

/**
 * Totals, split by state on purpose.
 *
 * There is deliberately no single "total donated" number here. A caller has to
 * choose which question it means, because the honest answer to "how much has
 * this user given" is `settledUsd` and nothing else — reporting a pledged
 * amount as given is the one failure mode this whole module exists to prevent.
 */
export function pledgeTotals(pledges: readonly Pledge[]): PledgeTotals {
  const sum = (p: readonly Pledge[]) => round2(p.reduce((a, x) => a + x.amountUsd, 0))
  return {
    pledgedUsd: sum(pledges.filter((p) => p.state === "pledged")),
    lockedUsd: sum(pledges.filter((p) => p.state === "locked")),
    settledUsd: sum(pledges.filter((p) => p.state === "settled")),
    atRiskUsd: round2(pledges.reduce((a, x) => a + x.atRiskUsd, 0)),
    compoundedUsd: round2(pledges.reduce((a, x) => a + x.restakeNetUsd, 0)),
  }
}

/** Plain-language label for a state, so no surface invents its own wording. */
export const PLEDGE_STATE_LABEL: Record<PledgeState, string> = {
  pledged: "Earmarked, still at risk",
  locked: "Locked for the charity",
  settled: "Received by the charity",
}

/**
 * Whether an amount in this state may be described to anyone as donated.
 * Only one state qualifies, and surfaces check this rather than guessing.
 */
export function countsAsDonated(state: PledgeState): boolean {
  return state === "settled"
}

// ── helpers ──────────────────────────────────────────────────────────

function clampPct(v: number): number {
  const { min, max } = RESTAKE_POLICY_BOUNDS.maxPledgeAtRiskPct
  if (!Number.isFinite(v)) return min
  return Math.min(Math.max(Math.round(v), min), max)
}

function round2(v: number): number {
  return Math.round(v * 100) / 100
}

function fmt(v: number): string {
  return `$${round2(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}
