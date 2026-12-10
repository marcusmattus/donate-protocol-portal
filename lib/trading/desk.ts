/**
 * Trade desk — quoting DeFi swaps and centralised spot orders side by side.
 *
 * The desk exists to make one comparison possible: the same notional, priced
 * on-chain through an aggregator and on a connected exchange, with the full
 * cost of each shown in the same units. Those two routes fail differently —
 * an AMM charges you price impact that grows with size, an exchange charges a
 * flat taker fee that does not — so the cheaper venue genuinely depends on how
 * much you are trading, and a single hardcoded preference would be wrong half
 * the time.
 *
 * ## What this module does not do
 *
 * It does not place orders. Nothing in this repository places an order on any
 * exchange; `planTrade` produces a quote, a rule verdict and (via the caller)
 * an execution intent, and the intent is filled on paper. That is a deliberate
 * stopping point, not an unfinished edge: live order placement needs withdrawal
 * -free API scoping, a reconciliation loop and a kill switch, none of which are
 * built, and a connector that half-works is worse than none.
 *
 * `LIVE_EXECUTION_WIRED` is exported as `false` so a surface can state that
 * plainly rather than implying a capability. When it becomes true, the rulebook
 * and the Risk Engine already gate it.
 *
 * ## Composition order
 *
 * Always: quote → rules → risk → intent. The desk quotes and asks the rulebook;
 * it never calls the Risk Engine itself, because risk assessment belongs to a
 * normalized signal and a quote is not one. A caller that wants the whole chain
 * normalizes a signal, assesses it, and passes the decision back into
 * `evaluateTrade`.
 */

import { priceImpactPct } from "@/lib/charity-ramp"
import {
  type SignalOrigin,
  type TradeKind,
  type TradeRuleVerdict,
  type TradeVenue,
  type TradingDonationPolicy,
  donationSplit,
  evaluateTrade,
} from "@/lib/rules/trading-donation"

/** No code path in this repository submits an order to an exchange. */
export const LIVE_EXECUTION_WIRED = false

export type TradeSide = "BUY" | "SELL"

export interface TradeMarket {
  /** Canonical id used across the desk. */
  id: string
  base: string
  quote: string
  /** Both legs are stablecoins, so impact and spread are an order tighter. */
  stable: boolean
  /** Pool fee charged by the AMM route, basis points. */
  ammFeeBps: number
  /** Typical top-of-book spread on a centralised venue, basis points. */
  cexSpreadBps: number
  /** Indicative mark, USD. Demo value; wire to a live feed before mainnet. */
  markUsd: number
}

/**
 * Markets the desk quotes.
 *
 * Marks are demo values in the same spirit as `lib/yield-venues.ts`. Fee and
 * spread shapes are the part that matters here and they are realistic: stables
 * trade at a basis point, majors at tens.
 */
export const TRADE_MARKETS: readonly TradeMarket[] = [
  { id: "SOL/USDC", base: "SOL", quote: "USDC", stable: false, ammFeeBps: 20, cexSpreadBps: 2, markUsd: 181.2 },
  { id: "ETH/USDC", base: "ETH", quote: "USDC", stable: false, ammFeeBps: 25, cexSpreadBps: 1, markUsd: 3_120.5 },
  { id: "BTC/USDC", base: "BTC", quote: "USDC", stable: false, ammFeeBps: 25, cexSpreadBps: 1, markUsd: 67_400 },
  { id: "JUP/USDC", base: "JUP", quote: "USDC", stable: false, ammFeeBps: 30, cexSpreadBps: 6, markUsd: 0.92 },
  { id: "USDC/USDT", base: "USDC", quote: "USDT", stable: true, ammFeeBps: 1, cexSpreadBps: 1, markUsd: 1.0 },
] as const

export function findMarket(id: unknown): TradeMarket | null {
  if (typeof id !== "string") return null
  return TRADE_MARKETS.find((m) => m.id.toUpperCase() === id.toUpperCase()) ?? null
}

/**
 * Published tier-0 spot taker fees, basis points.
 *
 * Tier 0 is the honest default: it is what a new key pays, and quoting a
 * volume-discounted tier the user has not earned would understate every cost.
 */
export const CEX_TAKER_FEE_BPS: Record<string, number> = {
  kraken: 26,
  binance: 10,
  bybit: 10,
  coinbase: 60,
  okx: 10,
  kucoin: 10,
}

export interface TradeQuoteInput {
  kind: TradeKind
  marketId: string
  side: TradeSide
  notionalUsd: number
  /** Required for `cex_spot`, ignored for `defi_swap`. */
  exchangeId?: string | null
}

export interface TradeQuote {
  kind: TradeKind
  marketId: string
  side: TradeSide
  notionalUsd: number
  exchangeId: string | null
  /** Price moved against you by taking liquidity. Zero on a CEX limit book quote. */
  priceImpactBps: number
  /** Venue fee: AMM pool fee or exchange taker fee. */
  feeBps: number
  /** Half-spread crossed on a centralised venue. Zero on an AMM. */
  spreadBps: number
  /** Everything above, summed. This is the number the rulebook checks. */
  totalCostBps: number
  totalCostUsd: number
  /** Notional actually working after costs. */
  effectiveNotionalUsd: number
  /** Human-readable route, for the receipt. */
  route: string[]
  markUsd: number
  /** Units of the base asset this notional buys at the mark. */
  baseQuantity: number
}

const CENTS = (n: number) => Math.round(n * 100) / 100
const BPS = (n: number) => Math.round(n * 100) / 100

/**
 * Price one trade.
 *
 * Pure and deterministic. The DeFi leg reuses `priceImpactPct` from the charity
 * ramp rather than growing a second impact model — one square-root curve for the
 * whole codebase means a swap quoted on the trade desk and the same swap quoted
 * inside a ramp tranche cannot disagree.
 */
export function quoteTrade(input: TradeQuoteInput): TradeQuote | null {
  const market = findMarket(input.marketId)
  if (!market) return null
  if (input.kind === "cex_spot" && !input.exchangeId) return null

  const notional = Math.max(0, input.notionalUsd)

  let priceImpactBps = 0
  let feeBps = 0
  let spreadBps = 0
  let route: string[]

  if (input.kind === "defi_swap") {
    // Impact is the dominant cost on-chain and it grows with size.
    priceImpactBps = BPS(priceImpactPct(notional, market.stable) * 100)
    feeBps = market.ammFeeBps
    route = market.stable
      ? ["Jupiter", "Orca Whirlpool", market.id]
      : ["Jupiter", "Raydium CLMM", "Orca Whirlpool", market.id]
  } else {
    // On a book you cross the spread and pay a flat taker fee; size does not
    // move either until you are large relative to the book, which at these
    // notionals you are not.
    const exchangeId = (input.exchangeId ?? "").toLowerCase()
    feeBps = CEX_TAKER_FEE_BPS[exchangeId] ?? 25
    spreadBps = BPS(market.cexSpreadBps / 2)
    route = [exchangeId, "spot", market.id]
  }

  const totalCostBps = BPS(priceImpactBps + feeBps + spreadBps)
  const totalCostUsd = CENTS((notional * totalCostBps) / 10_000)

  return {
    kind: input.kind,
    marketId: market.id,
    side: input.side,
    notionalUsd: CENTS(notional),
    exchangeId: input.kind === "cex_spot" ? (input.exchangeId ?? "").toLowerCase() : null,
    priceImpactBps,
    feeBps,
    spreadBps,
    totalCostBps,
    totalCostUsd,
    effectiveNotionalUsd: CENTS(Math.max(0, notional - totalCostUsd)),
    route,
    markUsd: market.markUsd,
    baseQuantity: Math.round((notional / market.markUsd) * 1e8) / 1e8,
  }
}

/**
 * Quote the same trade on-chain and on every exchange with a credential.
 *
 * Cheapest total cost first. This is the comparison that justifies holding both
 * a wallet and exchange keys: at $100 the AMM usually wins on fees, and by
 * $50,000 impact has overtaken a taker fee on all but the deepest pairs.
 */
export function compareVenues(
  marketId: string,
  side: TradeSide,
  notionalUsd: number,
  exchangeIds: string[]
): TradeQuote[] {
  const quotes: TradeQuote[] = []
  const defi = quoteTrade({ kind: "defi_swap", marketId, side, notionalUsd })
  if (defi) quotes.push(defi)
  for (const exchangeId of exchangeIds) {
    const q = quoteTrade({ kind: "cex_spot", marketId, side, notionalUsd, exchangeId })
    if (q) quotes.push(q)
  }
  return quotes.sort(
    (a, b) => a.totalCostBps - b.totalCostBps || (a.exchangeId ?? "").localeCompare(b.exchangeId ?? "")
  )
}

// ── Planning ────────────────────────────────────────────────────────────────

export interface TradePlanInput extends TradeQuoteInput {
  requestedVenue: TradeVenue
  origin: SignalOrigin
  currentExposureUsd: number
  credentialValidated: boolean | null
  /**
   * The Risk Engine's decision, when one exists. Null while quoting, which the
   * rulebook reads as "paper only, and say why".
   */
  riskDecision?: Parameters<typeof evaluateTrade>[0]["riskDecision"]
}

export interface DonationPledge {
  ratePct: number
  /** What the charity receives at each profit scenario, after the pledge rate. */
  scenarios: { profitUsd: number; donationUsd: number; retainedUsd: number }[]
  /** Whether policy permits donating trade profit at all. */
  permittedBySourcePolicy: boolean
  note: string
}

export interface TradePlan {
  quote: TradeQuote
  rules: TradeRuleVerdict
  pledge: DonationPledge
  /** True only when the rules allow it *and* an executor exists. Today: never. */
  executable: boolean
  /** Why it is not executable, when it is not. */
  executionNote: string
}

/**
 * Scenario profits used for the pledge preview, as a share of notional.
 *
 * Fixed percentages rather than a prediction: the desk has no view on where a
 * trade lands, and inventing one would dress a guess as a forecast. These show
 * the *shape* of the pledge — what the charity gets if the trade makes 1%, 5%
 * or 10% — which is the part policy actually determines.
 */
const PROFIT_SCENARIO_PCT = [1, 5, 10] as const

/**
 * Quote a trade, check it against the rulebook, and show what the pledge means.
 *
 * Returns `null` only when the market or venue is unknown. Everything else —
 * blocked by policy, forced to paper, zero approved size — comes back as a plan
 * with the reasons attached, because a surface needs to render the refusal.
 */
export function planTrade(
  input: TradePlanInput,
  policy: TradingDonationPolicy
): TradePlan | null {
  const quote = quoteTrade(input)
  if (!quote) return null

  const rules = evaluateTrade(
    {
      kind: input.kind,
      notionalUsd: quote.notionalUsd,
      slippageBps: quote.totalCostBps,
      exchangeId: quote.exchangeId,
      credentialValidated: input.credentialValidated,
      currentExposureUsd: input.currentExposureUsd,
      requestedVenue: input.requestedVenue,
      origin: input.origin,
      riskDecision: input.riskDecision ?? null,
    },
    policy
  )

  const permittedBySourcePolicy = policy.donationSource === "yield_and_realized_profit"
  const base = rules.approvedNotionalUsd

  const pledge: DonationPledge = {
    ratePct: policy.donationRatePct,
    scenarios: PROFIT_SCENARIO_PCT.map((pct) => {
      const profitUsd = CENTS((base * pct) / 100)
      const split = donationSplit(profitUsd, policy)
      return { profitUsd, donationUsd: split.donationUsd, retainedUsd: split.retainedUsd }
    }),
    permittedBySourcePolicy,
    note: permittedBySourcePolicy
      ? `${policy.donationRatePct}% of realized profit on this trade is pledged to charity.`
      : "Policy currently permits donating yield only, so trade profit is retained. Switch the donation source to include realized profit.",
  }

  const executable = rules.decision !== "block" && rules.venue === "live" && LIVE_EXECUTION_WIRED

  return {
    quote,
    rules,
    pledge,
    executable,
    executionNote: LIVE_EXECUTION_WIRED
      ? rules.decision === "block"
        ? "Blocked by the rulebook; see the violations."
        : rules.venue === "paper"
          ? "Routes to paper. Enable live trading and validate a credential to place it for real."
          : "Cleared for live execution."
      : "Live order placement is not wired in this build. This plan fills on paper and is recorded in the audit ledger.",
  }
}

export const TRADE_KIND_LABEL: Record<TradeKind, string> = {
  defi_swap: "DeFi swap",
  cex_spot: "Exchange spot",
}
