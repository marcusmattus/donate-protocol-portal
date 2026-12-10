import { NextRequest, NextResponse } from "next/server"
import { currentUserIdAsync } from "@/lib/pipeline/current-user"
import {
  CEX_TAKER_FEE_BPS,
  LIVE_EXECUTION_WIRED,
  TRADE_KIND_LABEL,
  TRADE_MARKETS,
  compareVenues,
  findMarket,
  planTrade,
} from "@/lib/trading/desk"
import type { SignalOrigin, TradeKind, TradeVenue } from "@/lib/rules/trading-donation"
import { getPolicy } from "@/lib/rules/store"
import { listConnections } from "@/lib/exchanges/store"
import { EXCHANGES } from "@/lib/exchanges/catalog"

/**
 * Trade quoting — DeFi swaps and centralised spot, priced side by side.
 *
 *   GET  — the markets, the venues this user can quote on, and the fee table
 *   POST — quote one trade, check it against the rulebook, preview the pledge
 *
 * Read-only on both verbs. No order is placed, nothing is stored, and the
 * demo identity is fine: a quote is a calculation over public fee schedules.
 * `liveExecutionWired: false` travels in every response so a client cannot
 * mistake a plan for a fill.
 *
 * ## Why the risk decision is absent here
 *
 * `planTrade` is called with no risk decision, which the rulebook reads as
 * "paper only, and say why". That is correct for a quote: risk assessment
 * belongs to a normalized signal with a firing time and a correlation id, and
 * a hypothetical the user has not confirmed is not one. Asking the Risk Engine
 * to assess every keystroke would also write a ledger entry per keystroke.
 *
 * The consequence is visible and intended — a quote always reports
 * `venue: "paper"` with a `paper_first` note, even for a user who has live
 * trading enabled. The intent-minting path is where the real decision enters.
 */

export const dynamic = "force-dynamic"

const MAX_NOTIONAL_USD = 100_000_000
const KINDS: TradeKind[] = ["defi_swap", "cex_spot"]
const VENUES: TradeVenue[] = ["paper", "live"]
const ORIGINS: SignalOrigin[] = ["manual", "tradingview_alert", "strategy", "agent"]

/** Exchange ids this user holds a validated credential for. */
async function quotableExchanges(userId: string): Promise<string[]> {
  try {
    const rows = await listConnections(userId)
    return Array.from(new Set(rows.map((r) => r.exchange)))
  } catch {
    return []
  }
}

export async function GET(req: NextRequest) {
  const userId = await currentUserIdAsync(req)
  const connected = await quotableExchanges(userId)

  return NextResponse.json({
    markets: TRADE_MARKETS,
    kinds: KINDS.map((k) => ({ id: k, label: TRADE_KIND_LABEL[k] })),
    /** Exchanges with a stored credential — the ones worth quoting. */
    connectedExchanges: connected,
    /** Everything in the catalog, so a surface can offer a comparison anyway. */
    catalogExchanges: EXCHANGES.map((e) => ({ id: e.id, label: e.label })),
    takerFeeBps: CEX_TAKER_FEE_BPS,
    policy: getPolicy(userId),
    liveExecutionWired: LIVE_EXECUTION_WIRED,
  })
}

export async function POST(req: NextRequest) {
  const userId = await currentUserIdAsync(req)

  let body: Record<string, unknown>
  try {
    body = (await req.json()) as Record<string, unknown>
  } catch {
    return NextResponse.json({ error: "body must be JSON" }, { status: 400 })
  }

  const kind = body.kind as TradeKind
  if (!KINDS.includes(kind)) {
    return NextResponse.json({ error: `kind must be one of ${KINDS.join(", ")}` }, { status: 400 })
  }

  const market = findMarket(body.marketId)
  if (!market) {
    return NextResponse.json(
      { error: "unknown market", markets: TRADE_MARKETS.map((m) => m.id) },
      { status: 400 }
    )
  }

  const side = body.side === "SELL" ? "SELL" : body.side === "BUY" ? "BUY" : null
  if (!side) {
    return NextResponse.json({ error: "side must be BUY or SELL" }, { status: 400 })
  }

  const notionalUsd = Number(body.notionalUsd)
  if (!Number.isFinite(notionalUsd) || notionalUsd <= 0 || notionalUsd > MAX_NOTIONAL_USD) {
    return NextResponse.json({ error: "notionalUsd must be a positive number" }, { status: 400 })
  }

  const requestedVenue = VENUES.includes(body.requestedVenue as TradeVenue)
    ? (body.requestedVenue as TradeVenue)
    : "paper"
  const origin = ORIGINS.includes(body.origin as SignalOrigin)
    ? (body.origin as SignalOrigin)
    : "manual"

  const exchangeId =
    typeof body.exchangeId === "string" && body.exchangeId.trim()
      ? body.exchangeId.trim().toLowerCase()
      : null
  if (kind === "cex_spot" && !exchangeId) {
    return NextResponse.json({ error: "a cex_spot quote needs an exchangeId" }, { status: 400 })
  }

  const currentExposureRaw = Number(body.currentExposureUsd)
  const currentExposureUsd =
    Number.isFinite(currentExposureRaw) && currentExposureRaw > 0 ? currentExposureRaw : 0

  const policy = getPolicy(userId)

  // Validation state is read from the store, never taken from the body: a
  // caller claiming `credentialValidated: true` would be claiming its own key
  // works.
  let credentialValidated: boolean | null = null
  if (exchangeId) {
    try {
      const rows = await listConnections(userId)
      const match = rows.find((r) => r.exchange === exchangeId)
      credentialValidated = match ? match.validation?.status === "valid" : false
    } catch {
      credentialValidated = false
    }
  }

  const plan = planTrade(
    {
      kind,
      marketId: market.id,
      side,
      notionalUsd,
      exchangeId,
      requestedVenue,
      origin,
      currentExposureUsd,
      credentialValidated,
    },
    policy
  )
  if (!plan) {
    return NextResponse.json({ error: "trade could not be quoted" }, { status: 400 })
  }

  const connected = await quotableExchanges(userId)
  const comparisonVenues = connected.length > 0 ? connected : EXCHANGES.map((e) => e.id)

  return NextResponse.json({
    plan,
    /** The same notional on-chain and on every quotable exchange, cheapest first. */
    comparison: compareVenues(market.id, side, notionalUsd, comparisonVenues),
    comparedExchanges: comparisonVenues,
    usedConnectedExchanges: connected.length > 0,
    policy,
    liveExecutionWired: LIVE_EXECUTION_WIRED,
  })
}
