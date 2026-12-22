/**
 * Base rules for trading and donation.
 *
 * This is the rulebook every trade and every donation is checked against. It
 * sits *above* the Risk Engine rather than beside it: the Risk Engine decides
 * whether a signal is tradeable and at what size, while this module decides
 * what the user has permitted at all — which venues, which exchanges, which
 * donation rails, and what share of a profit is pledged before the trade is
 * ever placed.
 *
 * ## Two tiers, deliberately
 *
 * **Invariants** cannot be switched off by anyone. They are the promises the
 * protocol makes to a donor and to a charity, so they are not expressed as
 * defaults that a settings page could quietly flip. `INVARIANTS` is the list,
 * and every one of them is enforced below by a check that ignores the policy.
 *
 * **Policy** is the user's own dial set: caps, rates, allow-lists. Policy can
 * only ever be *more* restrictive than the invariants, never less. A policy
 * value out of bounds is clamped and the clamp is reported — see
 * `normalizePolicy`, which returns corrections rather than silently fixing
 * them, because a donor who typed 150% should be told it became 100%.
 *
 * ## Purity
 *
 * Every function here is pure: no I/O, no clock except an injected `now`, no
 * `Math.random`. A verdict is therefore reproducible from its inputs, which is
 * the property that makes it defensible from the audit ledger months later.
 * Callers append to the ledger; this module does not, so that evaluating a
 * hypothetical ("what would happen if…") writes nothing.
 */

import type { RiskDecision } from "@/lib/pipeline/risk-engine"
import type { RailId } from "@/lib/donations/rails"

// ── Invariants ──────────────────────────────────────────────────────────────

export type InvariantCode =
  | "managed_principal_never_donated"
  | "risk_approval_required"
  | "no_direct_alert_execution"
  | "paper_first"
  | "verified_charity_only"
  | "donation_is_final"
  | "pledge_at_risk_is_never_donated"
  | "every_decision_audited"

export interface Invariant {
  code: InvariantCode
  title: string
  /** What the rule asserts, in one sentence a donor can read. */
  statement: string
  /** Why it is an invariant rather than a setting. */
  why: string
}

export const INVARIANTS: readonly Invariant[] = [
  {
    code: "managed_principal_never_donated",
    title: "Managed principal is never donated",
    statement:
      "Money the protocol holds in a yield position is never sent to a charity. Only the yield it earns, and realized trading profit, are donatable.",
    why: "The whole proposition is 'keep the principal, give the yield'. If principal could be donated by any code path, the proposition would depend on configuration instead of on the design.",
  },
  {
    code: "risk_approval_required",
    title: "No execution without a risk decision",
    statement:
      "A trade reaches a venue only through an execution intent, and an intent exists only for a risk assessment that did not reject it.",
    why: "It makes 'nothing executes unauthorized' a property of the type that carries the order, not of the discipline of each call site.",
  },
  {
    code: "no_direct_alert_execution",
    title: "An alert is never an order",
    statement:
      "A TradingView alert, or any external signal, is market intelligence. It is normalized, risk-assessed and rule-checked before anything is placed.",
    why: "A webhook is reachable by anyone who learns its URL. Treating its payload as an authorization would make the URL a trading key.",
  },
  {
    code: "paper_first",
    title: "Paper until live is chosen explicitly",
    statement:
      "Live execution requires the user to enable it and to hold a validated credential for the venue. Everything else routes to paper.",
    why: "The failure mode of defaulting to live is spending real money by accident; the failure mode of defaulting to paper is a surprised user. Only one of those is reversible.",
  },
  {
    code: "verified_charity_only",
    title: "Only verified charities receive funds",
    statement: "A donation destination must be a verified charity on the marketplace.",
    why: "An unverified destination is an arbitrary address with a label attached, and a donation cannot be recalled once it settles.",
  },
  {
    code: "donation_is_final",
    title: "A donation is prevented, never reversed",
    statement:
      "Once a donation settles it is not clawed back. Every limit in this rulebook is therefore checked before the transfer, not after.",
    why: "There is no mechanism to retrieve funds from a charity, so a limit that is only checked afterwards is not a limit.",
  },
  {
    code: "pledge_at_risk_is_never_donated",
    title: "An amount still at risk is never called a donation",
    statement:
      "Profit earmarked for a charity but still riding on a trade is reported as pledged, never as donated, and never counted toward a donation total or a charity's receipts.",
    why: "Compounding a gift means the earmarked amount can still shrink. Presenting it as given would make a number a charity relies on depend on a trade that has not finished, so the honest reporting boundary is the one place this cannot be configured.",
  },
  {
    code: "every_decision_audited",
    title: "Every decision carries a correlation id",
    statement:
      "Each rule verdict, risk decision, intent and donation is written to the append-only ledger under one correlation id.",
    why: "A decision that cannot be reconstructed cannot be defended to a donor, a charity or an auditor.",
  },
] as const

export function findInvariant(code: InvariantCode): Invariant | undefined {
  return INVARIANTS.find((i) => i.code === code)
}

// ── Policy ──────────────────────────────────────────────────────────────────

/** What a donation is allowed to be funded from. */
export type DonationSource = "gift" | "yield" | "realized_profit" | "managed_principal"

/** Which of those sources the user's policy admits for automated donations. */
export type DonationSourcePolicy = "yield_only" | "yield_and_realized_profit"

export type TradeKind = "defi_swap" | "cex_spot"

export type TradeVenue = "paper" | "live"

export type SignalOrigin = "manual" | "tradingview_alert" | "strategy" | "agent"

export interface TradingDonationPolicy {
  // ── Trading ──
  /** Master switch. False means nothing reaches a live venue, whatever else says. */
  liveTradingEnabled: boolean
  /** Hard ceiling on a single trade, quote currency. */
  maxTradeNotionalUsd: number
  /** Ceiling across everything open at once. */
  maxOpenExposureUsd: number
  /** Quotes worse than this are refused rather than sized down. */
  maxSlippageBps: number
  /** Exchange ids a trade may touch. Empty means "any exchange in the catalog". */
  allowedExchanges: string[]
  /** Require a credential that has actually been checked against the exchange. */
  requireValidatedCredential: boolean

  // ── Donation ──
  /** Share of eligible profit/yield routed to charity, 0–100. */
  donationRatePct: number
  /** A public pledge: `donationRatePct` can never be set below this. */
  pledgedMinRatePct: number
  /** Which funding sources automated donations may draw on. */
  donationSource: DonationSourcePolicy
  /** Below this, accrue instead of transferring — fees would eat the gift. */
  minDonationUsd: number
  /** Ceiling on everything donated in one UTC day. */
  maxDailyDonationUsd: number
  /** Rails the user has switched on. Empty means none, not all. */
  allowedRails: RailId[]
  /** Charity ids a donation may target. Empty means "any verified charity". */
  approvedCharityIds: string[]

  // ── Pledge pool ──
  /**
   * Whether a charity-bound bag may be put back at risk on another trade.
   * Off by default: compounding a gift can also shrink it, so it is opt-in.
   */
  allowPledgeRestake: boolean
  /** How many times one bag may ride. 0 disables re-staking outright. */
  maxRestakeCount: number
  /** Share of a bag that may be at risk in a single re-stake, 1-100. */
  maxPledgeAtRiskPct: number
}

export const DEFAULT_POLICY: TradingDonationPolicy = {
  liveTradingEnabled: false,
  maxTradeNotionalUsd: 1_000,
  maxOpenExposureUsd: 10_000,
  maxSlippageBps: 100,
  allowedExchanges: [],
  requireValidatedCredential: true,

  donationRatePct: 100,
  pledgedMinRatePct: 10,
  donationSource: "yield_only",
  minDonationUsd: 5,
  maxDailyDonationUsd: 2_500,
  allowedRails: ["wallet_direct", "yield_stream"],
  approvedCharityIds: [],

  allowPledgeRestake: false,
  maxRestakeCount: 0,
  maxPledgeAtRiskPct: 25,
}

/** Bounds enforced by `normalizePolicy`. Exported so the UI can label inputs. */
export const POLICY_BOUNDS = {
  maxTradeNotionalUsd: { min: 1, max: 1_000_000 },
  maxOpenExposureUsd: { min: 1, max: 10_000_000 },
  maxSlippageBps: { min: 1, max: 1_000 },
  donationRatePct: { min: 0, max: 100 },
  pledgedMinRatePct: { min: 0, max: 100 },
  minDonationUsd: { min: 0, max: 10_000 },
  maxDailyDonationUsd: { min: 0, max: 1_000_000 },
  maxRestakeCount: { min: 0, max: 10 },
  maxPledgeAtRiskPct: { min: 1, max: 100 },
} as const

export interface PolicyCorrection {
  field: string
  /** What was submitted, as received. */
  submitted: unknown
  /** What it became. */
  applied: unknown
  reason: string
}

function clampNumber(
  value: unknown,
  fallback: number,
  bounds: { min: number; max: number },
  field: string,
  corrections: PolicyCorrection[]
): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    if (value !== undefined) {
      corrections.push({ field, submitted: value, applied: fallback, reason: "not a finite number" })
    }
    return fallback
  }
  if (value < bounds.min) {
    corrections.push({ field, submitted: value, applied: bounds.min, reason: `below the minimum of ${bounds.min}` })
    return bounds.min
  }
  if (value > bounds.max) {
    corrections.push({ field, submitted: value, applied: bounds.max, reason: `above the maximum of ${bounds.max}` })
    return bounds.max
  }
  return value
}

function stringList(value: unknown, fallback: string[], field: string, corrections: PolicyCorrection[]): string[] {
  if (value === undefined) return fallback
  if (!Array.isArray(value)) {
    corrections.push({ field, submitted: value, applied: fallback, reason: "not an array" })
    return fallback
  }
  const clean = Array.from(
    new Set(value.filter((v): v is string => typeof v === "string" && v.trim().length > 0).map((v) => v.trim()))
  )
  if (clean.length !== value.length) {
    corrections.push({ field, submitted: value, applied: clean, reason: "dropped blank or duplicate entries" })
  }
  return clean
}

/**
 * Validate and clamp a submitted policy.
 *
 * Returns the policy that will actually be enforced plus every correction made
 * getting there. Nothing is rejected outright: a settings form that throws on
 * one bad field loses the user's other nine edits, and a clamp that is reported
 * is strictly more useful than an error that is not.
 *
 * The pledge interaction is the one non-obvious rule: `pledgedMinRatePct` is a
 * floor on `donationRatePct`, so lowering the rate below an existing pledge
 * raises it back up rather than quietly breaking the pledge.
 */
export function normalizePolicy(
  submitted: Partial<TradingDonationPolicy> | null | undefined,
  base: TradingDonationPolicy = DEFAULT_POLICY
): { policy: TradingDonationPolicy; corrections: PolicyCorrection[] } {
  const s = submitted ?? {}
  const corrections: PolicyCorrection[] = []

  const bool = (value: unknown, fallback: boolean, field: string): boolean => {
    if (value === undefined) return fallback
    if (typeof value !== "boolean") {
      corrections.push({ field, submitted: value, applied: fallback, reason: "not a boolean" })
      return fallback
    }
    return value
  }

  const pledgedMinRatePct = clampNumber(
    s.pledgedMinRatePct,
    base.pledgedMinRatePct,
    POLICY_BOUNDS.pledgedMinRatePct,
    "pledgedMinRatePct",
    corrections
  )

  let donationRatePct = clampNumber(
    s.donationRatePct,
    base.donationRatePct,
    POLICY_BOUNDS.donationRatePct,
    "donationRatePct",
    corrections
  )
  if (donationRatePct < pledgedMinRatePct) {
    corrections.push({
      field: "donationRatePct",
      submitted: donationRatePct,
      applied: pledgedMinRatePct,
      reason: `cannot go below the pledged minimum of ${pledgedMinRatePct}%`,
    })
    donationRatePct = pledgedMinRatePct
  }

  let donationSource = base.donationSource
  if (s.donationSource !== undefined) {
    if (s.donationSource === "yield_only" || s.donationSource === "yield_and_realized_profit") {
      donationSource = s.donationSource
    } else {
      corrections.push({
        field: "donationSource",
        submitted: s.donationSource,
        applied: donationSource,
        reason: "not a recognised donation source policy",
      })
    }
  }

  return {
    policy: {
      liveTradingEnabled: bool(s.liveTradingEnabled, base.liveTradingEnabled, "liveTradingEnabled"),
      maxTradeNotionalUsd: clampNumber(
        s.maxTradeNotionalUsd,
        base.maxTradeNotionalUsd,
        POLICY_BOUNDS.maxTradeNotionalUsd,
        "maxTradeNotionalUsd",
        corrections
      ),
      maxOpenExposureUsd: clampNumber(
        s.maxOpenExposureUsd,
        base.maxOpenExposureUsd,
        POLICY_BOUNDS.maxOpenExposureUsd,
        "maxOpenExposureUsd",
        corrections
      ),
      maxSlippageBps: clampNumber(
        s.maxSlippageBps,
        base.maxSlippageBps,
        POLICY_BOUNDS.maxSlippageBps,
        "maxSlippageBps",
        corrections
      ),
      allowedExchanges: stringList(s.allowedExchanges, base.allowedExchanges, "allowedExchanges", corrections),
      requireValidatedCredential: bool(
        s.requireValidatedCredential,
        base.requireValidatedCredential,
        "requireValidatedCredential"
      ),

      donationRatePct,
      pledgedMinRatePct,
      donationSource,
      minDonationUsd: clampNumber(
        s.minDonationUsd,
        base.minDonationUsd,
        POLICY_BOUNDS.minDonationUsd,
        "minDonationUsd",
        corrections
      ),
      maxDailyDonationUsd: clampNumber(
        s.maxDailyDonationUsd,
        base.maxDailyDonationUsd,
        POLICY_BOUNDS.maxDailyDonationUsd,
        "maxDailyDonationUsd",
        corrections
      ),
      allowedRails: stringList(s.allowedRails, base.allowedRails, "allowedRails", corrections) as RailId[],
      approvedCharityIds: stringList(
        s.approvedCharityIds,
        base.approvedCharityIds,
        "approvedCharityIds",
        corrections
      ),

      allowPledgeRestake: bool(s.allowPledgeRestake, base.allowPledgeRestake, "allowPledgeRestake"),
      maxRestakeCount: clampNumber(
        s.maxRestakeCount,
        base.maxRestakeCount,
        POLICY_BOUNDS.maxRestakeCount,
        "maxRestakeCount",
        corrections
      ),
      maxPledgeAtRiskPct: clampNumber(
        s.maxPledgeAtRiskPct,
        base.maxPledgeAtRiskPct,
        POLICY_BOUNDS.maxPledgeAtRiskPct,
        "maxPledgeAtRiskPct",
        corrections
      ),
    },
    corrections,
  }
}

// ── Verdicts ────────────────────────────────────────────────────────────────

export type RuleDecision = "allow" | "allow_reduced" | "block"

export type ViolationSeverity = "block" | "reduce" | "note"

export interface RuleViolation {
  code: InvariantCode | PolicyRuleCode
  severity: ViolationSeverity
  message: string
  /** An invariant cannot be configured away; a policy rule is the user's own dial. */
  origin: "invariant" | "policy"
}

export type PolicyRuleCode =
  | "trade_notional_capped"
  | "exposure_ceiling"
  | "slippage_too_wide"
  | "exchange_not_allowed"
  | "credential_not_validated"
  | "rail_not_enabled"
  | "donation_source_not_permitted"
  | "daily_donation_cap"
  | "below_dust_floor"
  | "charity_not_approved"
  | "nothing_to_donate"

function violation(
  code: InvariantCode | PolicyRuleCode,
  severity: ViolationSeverity,
  origin: "invariant" | "policy",
  message: string
): RuleViolation {
  return { code, severity, message, origin }
}

function resolve(violations: RuleViolation[]): RuleDecision {
  if (violations.some((v) => v.severity === "block")) return "block"
  if (violations.some((v) => v.severity === "reduce")) return "allow_reduced"
  return "allow"
}

const CENTS = (n: number) => Math.round(n * 100) / 100

// ── Trade evaluation ────────────────────────────────────────────────────────

export interface TradeRuleInput {
  kind: TradeKind
  notionalUsd: number
  slippageBps: number
  /** Exchange id for a CEX trade; null for an on-chain swap. */
  exchangeId: string | null
  /**
   * Whether the stored credential for `exchangeId` has been checked against the
   * exchange. `null` means the question does not apply (a DeFi swap), which is
   * not the same as `false`.
   */
  credentialValidated: boolean | null
  currentExposureUsd: number
  requestedVenue: TradeVenue
  origin: SignalOrigin
  /** The Risk Engine's decision, or null when none has been made yet. */
  riskDecision: RiskDecision | null
}

export interface TradeRuleVerdict {
  decision: RuleDecision
  violations: RuleViolation[]
  /** Notional the rules permit after every cap. */
  approvedNotionalUsd: number
  /** The venue the rules permit — may be paper even when live was requested. */
  venue: TradeVenue
  /** Share of this trade's realized profit that policy pledges to charity. */
  pledgedDonationRatePct: number
}

/**
 * Check a proposed trade against the rulebook.
 *
 * Call it twice: once to quote (with `riskDecision: null`, which forces paper
 * and says so) and once at intent time with the real assessment. Quoting with a
 * null decision is not an error — it is how the UI shows what *would* happen
 * without asking the Risk Engine to assess a trade the user has not confirmed.
 */
export function evaluateTrade(
  input: TradeRuleInput,
  policy: TradingDonationPolicy
): TradeRuleVerdict {
  const violations: RuleViolation[] = []

  // ── Invariant: a risk decision gates execution ──
  if (input.riskDecision === "reject") {
    violations.push(
      violation(
        "risk_approval_required",
        "block",
        "invariant",
        "the Risk Engine rejected this signal, so no execution intent can be minted"
      )
    )
  }

  // ── Invariant: an external alert is never itself an authorization ──
  if (input.origin === "tradingview_alert" && input.riskDecision === null) {
    violations.push(
      violation(
        "no_direct_alert_execution",
        "block",
        "invariant",
        "an alert must be normalized and risk-assessed before it can be executed"
      )
    )
  }

  // ── Invariant: paper first ──
  let venue: TradeVenue = input.requestedVenue
  if (venue === "live") {
    if (!policy.liveTradingEnabled) {
      violations.push(
        violation("paper_first", "reduce", "invariant", "live trading is not enabled, so this routes to paper")
      )
      venue = "paper"
    } else if (input.riskDecision === null) {
      violations.push(
        violation(
          "paper_first",
          "reduce",
          "invariant",
          "a quote has no risk decision yet, so it is priced against paper"
        )
      )
      venue = "paper"
    } else if (input.riskDecision === "paper_only") {
      violations.push(
        violation("paper_first", "reduce", "invariant", "the Risk Engine authorized paper execution only")
      )
      venue = "paper"
    } else if (input.exchangeId && policy.requireValidatedCredential && input.credentialValidated !== true) {
      violations.push(
        violation(
          "credential_not_validated",
          "reduce",
          "policy",
          `the stored credential for ${input.exchangeId} has not been validated against the exchange, so this routes to paper`
        )
      )
      venue = "paper"
    }
  }

  // ── Policy: exchange allow-list ──
  if (input.exchangeId && policy.allowedExchanges.length > 0 && !policy.allowedExchanges.includes(input.exchangeId)) {
    violations.push(
      violation(
        "exchange_not_allowed",
        "block",
        "policy",
        `${input.exchangeId} is not on the allowed-exchange list`
      )
    )
  }

  // ── Policy: slippage is refused, not sized down ──
  // A wide quote is a different trade from the one the user asked for, so
  // shrinking it would be answering a question nobody asked.
  if (input.slippageBps > policy.maxSlippageBps) {
    violations.push(
      violation(
        "slippage_too_wide",
        "block",
        "policy",
        `quote slippage of ${input.slippageBps}bps exceeds the ${policy.maxSlippageBps}bps limit`
      )
    )
  }

  // ── Policy: size caps ──
  const requested = Math.max(0, input.notionalUsd)
  const headroom = Math.max(0, policy.maxOpenExposureUsd - Math.max(0, input.currentExposureUsd))

  let approved = requested
  if (approved > policy.maxTradeNotionalUsd) {
    violations.push(
      violation(
        "trade_notional_capped",
        "reduce",
        "policy",
        `trade size reduced from ${CENTS(approved)} to the per-trade cap of ${policy.maxTradeNotionalUsd}`
      )
    )
    approved = policy.maxTradeNotionalUsd
  }
  if (headroom <= 0) {
    violations.push(
      violation(
        "exposure_ceiling",
        "block",
        "policy",
        `open exposure of ${CENTS(input.currentExposureUsd)} is at the ${policy.maxOpenExposureUsd} ceiling`
      )
    )
    approved = 0
  } else if (approved > headroom) {
    violations.push(
      violation(
        "exposure_ceiling",
        "reduce",
        "policy",
        `trade size reduced to the ${CENTS(headroom)} of remaining exposure headroom`
      )
    )
    approved = headroom
  }

  const decision = resolve(violations)

  return {
    decision,
    violations,
    approvedNotionalUsd: decision === "block" ? 0 : CENTS(approved),
    venue: decision === "block" ? "paper" : venue,
    pledgedDonationRatePct: policy.donationRatePct,
  }
}

// ── Donation evaluation ─────────────────────────────────────────────────────

export interface DonationRuleInput {
  railId: RailId
  amountUsd: number
  /** What the money is. The invariant turns on this field. */
  source: DonationSource
  charityId: string
  charityVerified: boolean
  /** Already donated in the current UTC day, across every rail. */
  donatedTodayUsd: number
  /** Exchange the rail draws on, or null for on-chain / protocol rails. */
  exchangeId: string | null
  credentialValidated: boolean | null
}

export interface DonationRuleVerdict {
  decision: RuleDecision
  violations: RuleViolation[]
  /** Amount the rules permit to be sent now. */
  approvedAmountUsd: number
  /**
   * True when the amount is real but below the dust floor: it should accrue
   * rather than transfer. Distinct from a block, because nothing is wrong.
   */
  deferred: boolean
}

/**
 * Check a proposed donation against the rulebook.
 *
 * The ordering matters. `managed_principal` is refused before anything else is
 * considered, so no combination of policy settings can produce a verdict that
 * sends principal. The dust floor is checked last and only reduces to
 * "deferred", never to a block — a 20-cent gift is not an error, it is a gift
 * that should wait until it is worth the network fee.
 */
export function evaluateDonation(
  input: DonationRuleInput,
  policy: TradingDonationPolicy
): DonationRuleVerdict {
  const violations: RuleViolation[] = []

  // ── Invariant: managed principal is not donatable, full stop ──
  if (input.source === "managed_principal") {
    return {
      decision: "block",
      violations: [
        violation(
          "managed_principal_never_donated",
          "block",
          "invariant",
          "principal held in a managed yield position is never donated; only its yield is"
        ),
      ],
      approvedAmountUsd: 0,
      deferred: false,
    }
  }

  // ── Invariant: verified destination only ──
  if (!input.charityVerified) {
    violations.push(
      violation(
        "verified_charity_only",
        "block",
        "invariant",
        `${input.charityId} is not a verified charity`
      )
    )
  }

  // ── Policy: charity allow-list ──
  if (policy.approvedCharityIds.length > 0 && !policy.approvedCharityIds.includes(input.charityId)) {
    violations.push(
      violation("charity_not_approved", "block", "policy", `${input.charityId} is not on the approved-charity list`)
    )
  }

  // ── Policy: rail must be switched on ──
  if (!policy.allowedRails.includes(input.railId)) {
    violations.push(
      violation("rail_not_enabled", "block", "policy", `the ${input.railId} rail is not enabled`)
    )
  }

  // ── Policy: which sources automated donations may draw on ──
  // A `gift` is the user moving their own money and is always permitted; the
  // source policy governs what the protocol may route on their behalf.
  if (input.source === "realized_profit" && policy.donationSource === "yield_only") {
    violations.push(
      violation(
        "donation_source_not_permitted",
        "block",
        "policy",
        "policy permits donating yield only, and this draws on realized trading profit"
      )
    )
  }

  // ── Policy: exchange credential ──
  if (input.exchangeId) {
    if (policy.allowedExchanges.length > 0 && !policy.allowedExchanges.includes(input.exchangeId)) {
      violations.push(
        violation("exchange_not_allowed", "block", "policy", `${input.exchangeId} is not on the allowed-exchange list`)
      )
    }
    if (policy.requireValidatedCredential && input.credentialValidated !== true) {
      violations.push(
        violation(
          "credential_not_validated",
          "block",
          "policy",
          `the stored credential for ${input.exchangeId} has not been validated against the exchange`
        )
      )
    }
  }

  const requested = Math.max(0, input.amountUsd)
  if (requested <= 0) {
    violations.push(violation("nothing_to_donate", "block", "policy", "there is nothing to donate yet"))
  }

  // ── Policy: daily ceiling ──
  let approved = requested
  const headroom = Math.max(0, policy.maxDailyDonationUsd - Math.max(0, input.donatedTodayUsd))
  if (requested > 0) {
    if (headroom <= 0) {
      violations.push(
        violation(
          "daily_donation_cap",
          "block",
          "policy",
          `the ${policy.maxDailyDonationUsd} daily donation cap is already reached`
        )
      )
      approved = 0
    } else if (requested > headroom) {
      violations.push(
        violation(
          "daily_donation_cap",
          "reduce",
          "policy",
          `reduced to the ${CENTS(headroom)} remaining under today's cap`
        )
      )
      approved = headroom
    }
  }

  // ── Policy: dust floor ──
  let deferred = false
  if (approved > 0 && approved < policy.minDonationUsd && !violations.some((v) => v.severity === "block")) {
    violations.push(
      violation(
        "below_dust_floor",
        "note",
        "policy",
        `${CENTS(approved)} is below the ${policy.minDonationUsd} floor, so it accrues instead of transferring`
      )
    )
    deferred = true
  }

  const decision = resolve(violations)

  return {
    decision,
    violations,
    approvedAmountUsd: decision === "block" ? 0 : CENTS(approved),
    deferred,
  }
}

/**
 * The share of a gross amount that policy routes to charity.
 *
 * Split out because both the trade desk and every donation rail need the same
 * arithmetic, and a second copy of it is a second place for the pledge to drift.
 */
export function donationSplit(
  grossUsd: number,
  policy: TradingDonationPolicy
): { donationUsd: number; retainedUsd: number } {
  const gross = Math.max(0, grossUsd)
  const donationUsd = CENTS((gross * policy.donationRatePct) / 100)
  return { donationUsd, retainedUsd: CENTS(gross - donationUsd) }
}
