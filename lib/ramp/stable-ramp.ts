/**
 * Stable ramp — the execution leg for the charity ramp.
 *
 * `lib/charity-ramp.ts` plans a ramp: it splits a notional into tranches,
 * models price impact and venue fees, and projects yield and donations over a
 * horizon. It never touches a chain. This module turns that plan into concrete
 * swap requests for Circle App Kit, and nothing here executes anything — every
 * function is pure, so the whole surface is testable without a wallet, a
 * network, or a key.
 *
 * Deliberately keyless. Swaps run in the browser against the wallet the user
 * has already connected, so no private key, Circle API key, entity secret or
 * kit key exists anywhere in this codebase. A kit key would only ever be legal
 * server-side, and this ramp has no server-side signer by design.
 */

import { priceImpactPct, type RampConfig, type TrancheQuote } from "@/lib/charity-ramp"

/** Chains App Kit can swap on, split by the adapter each one needs. */
export const EVM_CHAINS = [
  "Arbitrum",
  "Arc",
  "Avalanche",
  "Base",
  "Ethereum",
  "HyperEVM",
  "Ink",
  "Linea",
  "Monad",
  "Optimism",
  "Plume",
  "Polygon",
  "Sei",
  "Sonic",
  "Unichain",
  "World_Chain",
  "XDC",
] as const

export const SOLANA_CHAINS = ["Solana"] as const

export type EvmChain = (typeof EVM_CHAINS)[number]
export type SolanaChain = (typeof SOLANA_CHAINS)[number]
export type RampChain = EvmChain | SolanaChain

export const RAMP_CHAINS: readonly RampChain[] = [...EVM_CHAINS, ...SOLANA_CHAINS]

export function adapterFor(chain: RampChain): "viem" | "solana" {
  return (SOLANA_CHAINS as readonly string[]).includes(chain) ? "solana" : "viem"
}

/**
 * Tokens this ramp will settle *into*.
 *
 * A ramp's whole point is ending in something that holds its value while the
 * yield leg runs, so the destination set is stables only. Ramping into a
 * volatile asset is a trade, not a ramp, and belongs on the trade desk where
 * the rulebook's risk checks apply.
 */
export const STABLE_TARGETS = ["USDC", "EURC", "USDT", "PYUSD", "DAI", "USDE"] as const
export type StableTarget = (typeof STABLE_TARGETS)[number]

export function isStableTarget(token: string): token is StableTarget {
  return (STABLE_TARGETS as readonly string[]).includes(token)
}

/** Above this notional the UI must warn before the swap button is offered. */
export const LARGE_TRADE_USD = 100

/** Circle's USDC contract on Arc, where the native gas asset *is* USDC. */
const ARC_USDC = "0x3600000000000000000000000000000000000000"

/**
 * On Arc the native gas asset and USDC are the same asset, so a USDC <-> NATIVE
 * swap in either direction is a no-op rather than a trade.
 *
 * This has to be caught before estimating: routing a same-asset pair wastes a
 * round trip and, worse, can come back with a plausible-looking quote and fee
 * for an exchange that does nothing. Both Arc networks behave this way.
 */
export function isArcSameAssetNoOp(
  chain: string,
  tokenIn: string,
  tokenOut: string,
): boolean {
  if (chain !== "Arc" && chain !== "Arc_Testnet") return false
  const sameAsUsdc = (t: string) =>
    t.toUpperCase() === "USDC" || t.toLowerCase() === ARC_USDC
  const isNative = (t: string) => t.toUpperCase() === "NATIVE"
  return (
    (sameAsUsdc(tokenIn) && isNative(tokenOut)) ||
    (isNative(tokenIn) && sameAsUsdc(tokenOut))
  )
}

/**
 * Slippage for one tranche, in basis points.
 *
 * Derived from the impact the planner already modelled for that tranche rather
 * than a flat default, because the two numbers describe the same trade. A
 * tranche whose modelled impact is 0.4% quoted against a 3% default tolerance
 * would accept eight times the loss the plan assumed, and the projection the
 * user approved would stop describing what they got.
 *
 * `headroomBps` covers the gap between estimate and execution. The result is
 * clamped: never tighter than the floor, which fails constantly on ordinary
 * volatility, and never looser than the ceiling, which is where MEV sandwiching
 * gets profitable.
 */
export const SLIPPAGE_FLOOR_BPS = 10
export const SLIPPAGE_CEILING_BPS = 300
export const DEFAULT_HEADROOM_BPS = 25

export function recommendedSlippageBps(
  sizeUsd: number,
  stable: boolean,
  headroomBps: number = DEFAULT_HEADROOM_BPS,
): number {
  const modelledBps = priceImpactPct(sizeUsd, stable) * 100
  const raw = Math.ceil(modelledBps + headroomBps)
  return Math.min(SLIPPAGE_CEILING_BPS, Math.max(SLIPPAGE_FLOOR_BPS, raw))
}

export type RampLegRefusal = {
  ok: false
  reason:
    | "amount_not_positive"
    | "amount_not_finite"
    | "same_token"
    | "unsupported_chain"
    | "target_not_stable"
    | "arc_same_asset"
  detail: string
}

export type RampLeg = {
  ok: true
  chain: RampChain
  adapter: "viem" | "solana"
  tokenIn: string
  tokenOut: StableTarget
  amountIn: string
  slippageBps: number
  sizeUsd: number
  /** True when the UI must show a large-amount warning first. */
  large: boolean
}

/**
 * Validate one leg of a ramp before anything is estimated or signed.
 *
 * Returns a typed refusal rather than throwing, so a caller can render the
 * reason next to the field that caused it instead of surfacing a stack trace.
 */
export function validateRampLeg(input: {
  chain: string
  tokenIn: string
  tokenOut: string
  amountIn: string
  sizeUsd: number
  stable?: boolean
}): RampLeg | RampLegRefusal {
  const { chain, tokenIn, tokenOut, amountIn, sizeUsd } = input

  const amount = Number(amountIn)
  if (!Number.isFinite(amount)) {
    return { ok: false, reason: "amount_not_finite", detail: `"${amountIn}" is not a number` }
  }
  if (amount <= 0) {
    return { ok: false, reason: "amount_not_positive", detail: "amount must be greater than zero" }
  }
  if (!(RAMP_CHAINS as readonly string[]).includes(chain)) {
    return { ok: false, reason: "unsupported_chain", detail: `${chain} is not a supported ramp chain` }
  }
  if (!isStableTarget(tokenOut)) {
    return {
      ok: false,
      reason: "target_not_stable",
      detail: `${tokenOut} is not a stable target; a ramp settles into one of ${STABLE_TARGETS.join(", ")}`,
    }
  }
  if (tokenIn.toUpperCase() === tokenOut.toUpperCase()) {
    return { ok: false, reason: "same_token", detail: `${tokenIn} to ${tokenOut} is not an exchange` }
  }
  // Checked before anything is estimated, per the Arc same-asset rule.
  if (isArcSameAssetNoOp(chain, tokenIn, tokenOut)) {
    return {
      ok: false,
      reason: "arc_same_asset",
      detail: "on Arc the native gas asset is USDC, so this pair is the same asset",
    }
  }

  const stable = input.stable ?? isStableTarget(tokenIn.toUpperCase())
  return {
    ok: true,
    chain: chain as RampChain,
    adapter: adapterFor(chain as RampChain),
    tokenIn,
    tokenOut,
    amountIn,
    slippageBps: recommendedSlippageBps(sizeUsd, stable),
    sizeUsd,
    large: sizeUsd > LARGE_TRADE_USD,
  }
}

/**
 * Turn a planned ramp into one leg per tranche.
 *
 * The planner's tranche sizes and impact model carry straight through, so what
 * executes is the schedule the user reviewed rather than a fresh one computed
 * at swap time.
 */
export function rampLegsFor(
  config: RampConfig,
  schedule: TrancheQuote[],
  chain: RampChain,
  tokenOut: StableTarget,
): Array<RampLeg | RampLegRefusal> {
  const stable = isStableTarget(config.sourceToken)
  return schedule.map((t) =>
    validateRampLeg({
      chain,
      tokenIn: config.sourceToken,
      tokenOut,
      amountIn: t.sizeUsd.toFixed(2),
      sizeUsd: t.sizeUsd,
      stable,
    }),
  )
}

/**
 * Stated plainly because the aggregator can change and the user is bound by
 * its terms, not ours.
 */
export const AGGREGATOR_NOTE =
  "Swaps route through a third-party DEX aggregator (currently LiFi). The aggregator may vary by route and is subject to change, and you are subject to its terms of service."

export const MAINNET_NOTE =
  "These swaps execute on mainnet and move real funds. Start with a small test amount."
