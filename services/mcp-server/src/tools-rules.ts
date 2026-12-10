import { z } from "zod"
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import {
  CEX_TAKER_FEE_BPS,
  CUSTODIAN_LABEL,
  CHARITIES,
  DEFAULT_POLICY,
  DONATION_RAILS,
  EXCHANGES,
  EXCHANGE_WITHDRAWAL_FEE_USD,
  INVARIANTS,
  LIVE_EXECUTION_WIRED,
  POLICY_BOUNDS,
  SETTLEMENT_LABEL,
  TRADE_MARKETS,
  compareRails,
  compareVenues,
  evaluateDonation,
  evaluateTrade,
  findMarket,
  findRail,
  normalizePolicy,
  quoteRail,
  quoteTrade,
  type Charity,
  type RailId,
  type TradingDonationPolicy,
} from "./data.js"

/**
 * Rules, donation rails and trade-desk tools.
 *
 * Registered separately from `tools.ts` because these share one awkward
 * constraint that the discovery and telemetry tools do not: **this server has
 * no session**, so it cannot know whose policy to apply.
 *
 * Rather than inventing a user, every tool here evaluates against
 * `DEFAULT_POLICY` and accepts an optional `policy` override, which is run
 * through `normalizePolicy` exactly as a web request would be. The responses
 * say which policy was used in `policyUsed`, so an agent reasoning about a
 * verdict can see the assumptions behind it rather than discovering later that
 * it reasoned about someone else's caps.
 *
 * The override is why the clamping matters here too: an agent that passes
 * `donationRatePct: 500` gets 100 and a correction explaining it, not a verdict
 * computed from a nonsense rate.
 *
 * Every tool in this file is read-only. None of them records a donation, places
 * an order or touches a credential — the write-capable `route_donation` lives
 * in `tools.ts` with the rest of the simulated pipeline.
 */

const RAIL_ID = z.enum([
  "wallet_direct",
  "yield_stream",
  "trade_skim",
  "exchange_withdraw",
  "recurring_dca",
])

const SIDE = z.enum(["BUY", "SELL"])
const TRADE_KIND = z.enum(["defi_swap", "cex_spot"])
const VENUE = z.enum(["paper", "live"])
const ORIGIN = z.enum(["manual", "tradingview_alert", "strategy", "agent"])
const RISK_DECISION = z.enum(["approve", "approve_reduced", "paper_only", "reject"])

/**
 * Optional policy override.
 *
 * Partial on purpose: an agent checking one cap should not have to restate the
 * other nine, and anything omitted falls back to the default.
 */
const POLICY_OVERRIDE = z
  .object({
    liveTradingEnabled: z.boolean().optional(),
    maxTradeNotionalUsd: z.number().optional(),
    maxOpenExposureUsd: z.number().optional(),
    maxSlippageBps: z.number().optional(),
    allowedExchanges: z.array(z.string()).optional(),
    requireValidatedCredential: z.boolean().optional(),
    donationRatePct: z.number().optional(),
    pledgedMinRatePct: z.number().optional(),
    donationSource: z.enum(["yield_only", "yield_and_realized_profit"]).optional(),
    minDonationUsd: z.number().optional(),
    maxDailyDonationUsd: z.number().optional(),
    allowedRails: z.array(RAIL_ID).optional(),
    approvedCharityIds: z.array(z.string()).optional(),
  })
  .optional()

function json(data: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }] }
}

function err(message: string) {
  return { isError: true, content: [{ type: "text" as const, text: message }] }
}

/** Resolve an override to a policy, reporting any clamp applied. */
function resolvePolicy(override: unknown): {
  policy: TradingDonationPolicy
  corrections: ReturnType<typeof normalizePolicy>["corrections"]
} {
  return normalizePolicy((override ?? {}) as Partial<TradingDonationPolicy>, DEFAULT_POLICY)
}

const POLICY_SOURCE_NOTE =
  "This server has no user session, so the protocol defaults were used unless a `policy` override was supplied. A signed-in user's own policy may be stricter."

export function registerRulesAndRailsTools(server: McpServer) {
  // ── Rules ──────────────────────────────────────────────────────────
  server.registerTool(
    "get_trading_donation_rules",
    {
      title: "Get trading and donation rules",
      description:
        "The base rulebook: the invariants no setting can switch off, the default policy, and the bounds each policy field is clamped to. Read this before proposing a trade or a donation.",
      inputSchema: {},
    },
    async () =>
      json({
        invariants: INVARIANTS,
        defaultPolicy: DEFAULT_POLICY,
        bounds: POLICY_BOUNDS,
        liveExecutionWired: LIVE_EXECUTION_WIRED,
        note: POLICY_SOURCE_NOTE,
      })
  )

  server.registerTool(
    "check_donation_rules",
    {
      title: "Check a donation against the rules",
      description:
        "Dry-run a proposed donation. Returns the decision, every violation with its code and whether it came from an invariant or from policy, and the amount that would actually be permitted. Writes nothing.",
      inputSchema: {
        railId: RAIL_ID,
        amountUsd: z.number().positive(),
        charityId: z.string().min(1),
        donatedTodayUsd: z.number().nonnegative().optional(),
        exchangeId: z.string().optional(),
        credentialValidated: z.boolean().optional(),
        policy: POLICY_OVERRIDE,
      },
    },
    async ({ railId, amountUsd, charityId, donatedTodayUsd, exchangeId, credentialValidated, policy }) => {
      const rail = findRail(railId)
      if (!rail) return err(`Unknown rail: ${railId}`)

      const charity = CHARITIES.find((c: Charity) => c.id === charityId)
      if (!charity) return err(`Unknown charity: ${charityId}`)

      const resolved = resolvePolicy(policy)

      // The source is the rail's own, never the caller's claim — relabelling a
      // yield stream as a gift would be a way around the source policy.
      const verdict = evaluateDonation(
        {
          railId: rail.id,
          amountUsd,
          source: rail.source,
          charityId: charity.id,
          charityVerified: charity.verified,
          donatedTodayUsd: donatedTodayUsd ?? 0,
          exchangeId: rail.needsExchange ? (exchangeId ?? null) : null,
          credentialValidated: rail.needsExchange ? (credentialValidated ?? false) : null,
        },
        resolved.policy
      )

      return json({
        verdict,
        quote: quoteRail({ railId: rail.id, grossUsd: verdict.approvedAmountUsd, exchangeId }),
        source: rail.source,
        policyUsed: resolved.policy,
        policyCorrections: resolved.corrections,
        note: POLICY_SOURCE_NOTE,
      })
    }
  )

  server.registerTool(
    "check_trade_rules",
    {
      title: "Check a trade against the rules",
      description:
        "Dry-run a proposed trade. Returns the permitted size, the venue it would route to (paper or live), and every violation. Omit riskDecision to see what a quote looks like before the Risk Engine has run — which always routes to paper.",
      inputSchema: {
        kind: TRADE_KIND,
        notionalUsd: z.number().positive(),
        slippageBps: z.number().nonnegative(),
        exchangeId: z.string().optional(),
        requestedVenue: VENUE.optional(),
        origin: ORIGIN.optional(),
        riskDecision: RISK_DECISION.optional(),
        currentExposureUsd: z.number().nonnegative().optional(),
        credentialValidated: z.boolean().optional(),
        policy: POLICY_OVERRIDE,
      },
    },
    async (args) => {
      const resolved = resolvePolicy(args.policy)
      const isCex = args.kind === "cex_spot"
      if (isCex && !args.exchangeId) return err("a cex_spot trade needs an exchangeId")

      const verdict = evaluateTrade(
        {
          kind: args.kind,
          notionalUsd: args.notionalUsd,
          slippageBps: args.slippageBps,
          exchangeId: isCex ? (args.exchangeId ?? null) : null,
          credentialValidated: isCex ? (args.credentialValidated ?? false) : null,
          currentExposureUsd: args.currentExposureUsd ?? 0,
          requestedVenue: args.requestedVenue ?? "paper",
          origin: args.origin ?? "manual",
          riskDecision: args.riskDecision ?? null,
        },
        resolved.policy
      )

      return json({
        verdict,
        liveExecutionWired: LIVE_EXECUTION_WIRED,
        policyUsed: resolved.policy,
        policyCorrections: resolved.corrections,
        note: POLICY_SOURCE_NOTE,
      })
    }
  )

  // ── Donation rails ─────────────────────────────────────────────────
  server.registerTool(
    "list_donation_rails",
    {
      title: "List donation rails",
      description:
        "Every way to donate: who holds the money, when the charity receives it, what funds it, the fee shape, and the trade-off each rail makes.",
      inputSchema: {},
    },
    async () =>
      json({
        rails: DONATION_RAILS.map((r) => ({
          ...r,
          settlementLabel: SETTLEMENT_LABEL[r.settlement],
          custodianLabel: CUSTODIAN_LABEL[r.custodian],
        })),
        exchangeWithdrawalFeeUsd: EXCHANGE_WITHDRAWAL_FEE_USD,
        feesAreEstimates: true,
      })
  )

  server.registerTool(
    "quote_donation",
    {
      title: "Quote a donation",
      description:
        "Price one donation through one rail: fees split into flat and proportional, what the charity nets, and a warning when fees take an unreasonable share.",
      inputSchema: {
        railId: RAIL_ID,
        grossUsd: z.number().positive(),
        installments: z.number().int().positive().max(365).optional(),
        exchangeId: z.string().optional(),
      },
    },
    async ({ railId, grossUsd, installments, exchangeId }) => {
      const quote = quoteRail({ railId: railId as RailId, grossUsd, installments, exchangeId })
      return quote ? json(quote) : err(`Unknown rail: ${railId}`)
    }
  )

  server.registerTool(
    "compare_donation_rails",
    {
      title: "Compare donation rails",
      description:
        "The same amount priced across every rail, best net-to-charity first. The ranking changes with the amount, because a flat fee and a basis-point fee cross over.",
      inputSchema: {
        grossUsd: z.number().positive(),
        exchangeId: z.string().optional(),
      },
    },
    async ({ grossUsd, exchangeId }) => json({ grossUsd, ranked: compareRails(grossUsd, exchangeId) })
  )

  // ── Trade desk ─────────────────────────────────────────────────────
  server.registerTool(
    "quote_trade",
    {
      title: "Quote a trade",
      description:
        "Price a DeFi swap or an exchange spot order: price impact, venue fee, half-spread, and the total cost in basis points that the rulebook checks against the slippage limit.",
      inputSchema: {
        kind: TRADE_KIND,
        marketId: z.string().min(1),
        side: SIDE,
        notionalUsd: z.number().positive(),
        exchangeId: z.string().optional(),
      },
    },
    async ({ kind, marketId, side, notionalUsd, exchangeId }) => {
      if (!findMarket(marketId)) {
        return err(`Unknown market: ${marketId}. Known: ${TRADE_MARKETS.map((m) => m.id).join(", ")}`)
      }
      if (kind === "cex_spot" && !exchangeId) return err("a cex_spot quote needs an exchangeId")
      const quote = quoteTrade({ kind, marketId, side, notionalUsd, exchangeId })
      return quote
        ? json({ quote, liveExecutionWired: LIVE_EXECUTION_WIRED })
        : err("trade could not be quoted")
    }
  )

  server.registerTool(
    "compare_trade_venues",
    {
      title: "Compare trade venues",
      description:
        "The same notional priced on-chain and on each named exchange, cheapest total cost first. On-chain usually wins small and loses large, because impact grows with size and a taker fee does not.",
      inputSchema: {
        marketId: z.string().min(1),
        side: SIDE,
        notionalUsd: z.number().positive(),
        exchangeIds: z.array(z.string()).optional(),
      },
    },
    async ({ marketId, side, notionalUsd, exchangeIds }) => {
      if (!findMarket(marketId)) {
        return err(`Unknown market: ${marketId}. Known: ${TRADE_MARKETS.map((m) => m.id).join(", ")}`)
      }
      const venues = exchangeIds?.length ? exchangeIds : EXCHANGES.map((e) => e.id)
      return json({
        marketId,
        notionalUsd,
        comparison: compareVenues(marketId, side, notionalUsd, venues),
        takerFeeBps: CEX_TAKER_FEE_BPS,
      })
    }
  )

  // ── Discovery ──────────────────────────────────────────────────────
  server.registerTool(
    "list_exchanges",
    {
      title: "List exchanges",
      description:
        "Exchanges a credential can be stored for, and whether a stored credential can be checked against the live API. `canValidate: false` means the signing scheme could not be verified from this deployment, not that the exchange is unsupported.",
      inputSchema: {},
    },
    async () => json({ exchanges: EXCHANGES, markets: TRADE_MARKETS.map((m) => m.id) })
  )
}
