/**
 * Donation rails — the several ways money can reach a charity.
 *
 * One donate button is a product. Five rails is a protocol: the same gift can
 * originate from the user's own wallet, from the yield of a managed position,
 * from the profit on a closed trade, or from a balance sitting on a centralised
 * exchange. Each has a different custodian, a different settlement moment and a
 * different fee shape, and the honest thing is to say so per rail rather than
 * average them into one number.
 *
 * ## What a rail is, and is not
 *
 * A rail describes **where the money comes from and how it gets out**. It does
 * not decide whether the donation is permitted — that is
 * `lib/rules/trading-donation.ts`, and the two are deliberately separate so a
 * rail cannot grow its own notion of what is allowed. The composition order is
 * always: pick a rail, quote it, then check the quote against the rules.
 *
 * The `source` on each rail is what makes the principal invariant enforceable.
 * `yield_stream` is declared as funding from `yield`, so no amount of
 * configuration can turn it into a principal withdrawal; the rules module
 * refuses `managed_principal` outright and nothing here can claim otherwise.
 *
 * ## Fees
 *
 * Fee figures are Solana-devnet-era demo values, in the same spirit as
 * `lib/yield-venues.ts`. They are shaped correctly — a flat network fee behaves
 * differently from a basis-point fee as the gift gets smaller, which is exactly
 * what the dust floor in the rulebook exists to catch — but the constants
 * should be wired to live sources before mainnet. `FEES_ARE_ESTIMATES` is
 * exported so a surface can say that out loud instead of implying precision.
 */

import type { DonationSource } from "@/lib/rules/trading-donation"

export const FEES_ARE_ESTIMATES = true

export type RailId =
  | "wallet_direct"
  | "yield_stream"
  | "trade_skim"
  | "exchange_withdraw"
  | "recurring_dca"

/** Who holds the money at the moment the donation is initiated. */
export type Custodian = "self" | "protocol" | "exchange"

/** When the charity actually receives it. */
export type Settlement =
  | "instant"
  | "per_harvest"
  | "per_closed_trade"
  | "exchange_withdrawal_window"
  | "per_installment"

export interface RailRequirement {
  code: "wallet" | "yield_position" | "exchange_credential" | "withdrawal_permission" | "closed_trade"
  label: string
  /** Why the rail cannot work without it. */
  why: string
}

export interface DonationRail {
  id: RailId
  label: string
  /** One line a donor can read. */
  summary: string
  custodian: Custodian
  settlement: Settlement
  /** What the money is, which the rulebook turns on. */
  source: DonationSource
  /** Flat cost per transfer, USD. Dominates small gifts. */
  flatFeeUsd: number
  /** Proportional cost in basis points. Dominates large gifts. */
  feeBps: number
  /** Whether the rail needs a connected exchange to work at all. */
  needsExchange: boolean
  /** Whether the rail repeats on its own once configured. */
  recurring: boolean
  requirements: RailRequirement[]
  /** The trade-off, stated plainly. */
  tradeoff: string
}

const REQ: Record<RailRequirement["code"], RailRequirement> = {
  wallet: {
    code: "wallet",
    label: "A connected wallet",
    why: "the transfer is signed by the donor's own key, so there is nothing to sign without one",
  },
  yield_position: {
    code: "yield_position",
    label: "An open yield position",
    why: "there is no yield to skim until principal is deployed in a venue",
  },
  exchange_credential: {
    code: "exchange_credential",
    label: "A validated exchange credential",
    why: "the balance being drawn on sits with the exchange, reachable only through its API",
  },
  withdrawal_permission: {
    code: "withdrawal_permission",
    label: "Withdrawal permission on the API key",
    why: "a read-only or trade-only key can see the balance but cannot move it",
  },
  closed_trade: {
    code: "closed_trade",
    label: "A closed trade with realized profit",
    why: "an open position has mark-to-market gain, not profit, and marks can go back down",
  },
}

export const DONATION_RAILS: readonly DonationRail[] = [
  {
    id: "wallet_direct",
    label: "Direct from wallet",
    summary: "Sign one transfer from your own wallet straight to the charity's address.",
    custodian: "self",
    settlement: "instant",
    source: "gift",
    flatFeeUsd: 0.05,
    feeBps: 0,
    needsExchange: false,
    recurring: false,
    requirements: [REQ.wallet],
    tradeoff: "Cheapest and fastest, but it spends principal — nothing is earning while it waits.",
  },
  {
    id: "yield_stream",
    label: "Yield stream",
    summary:
      "Keep the principal working in a yield venue and route a share of each harvest to the charity.",
    custodian: "protocol",
    settlement: "per_harvest",
    source: "yield",
    flatFeeUsd: 0.05,
    feeBps: 0,
    needsExchange: false,
    recurring: true,
    requirements: [REQ.wallet, REQ.yield_position],
    tradeoff:
      "The gift compounds instead of ending, but nothing arrives until the first harvest and the rate rides the venue's APY.",
  },
  {
    id: "trade_skim",
    label: "Trade profit skim",
    summary: "Give a share of the realized profit on each closed trade, automatically.",
    custodian: "protocol",
    settlement: "per_closed_trade",
    source: "realized_profit",
    flatFeeUsd: 0,
    feeBps: 0,
    needsExchange: false,
    recurring: true,
    requirements: [REQ.closed_trade],
    tradeoff:
      "Costs nothing when you are flat and scales with how well you trade — which also means a losing month donates nothing.",
  },
  {
    id: "exchange_withdraw",
    label: "Exchange withdrawal",
    summary: "Withdraw from a connected exchange's spot balance directly to the charity.",
    custodian: "exchange",
    settlement: "exchange_withdrawal_window",
    source: "gift",
    flatFeeUsd: 1.5,
    feeBps: 0,
    needsExchange: true,
    recurring: false,
    requirements: [REQ.exchange_credential, REQ.withdrawal_permission],
    tradeoff:
      "Gives from funds already on an exchange with no bridging, but the exchange sets the fee and the timing, and the key needs withdrawal rights — the most dangerous permission to grant.",
  },
  {
    id: "recurring_dca",
    label: "Recurring gift",
    summary: "A fixed amount on a schedule, signed once and repeated.",
    custodian: "self",
    settlement: "per_installment",
    source: "gift",
    flatFeeUsd: 0.05,
    feeBps: 0,
    needsExchange: false,
    recurring: true,
    requirements: [REQ.wallet],
    tradeoff:
      "Predictable for the charity to plan against, but each installment pays its own network fee, so small frequent gifts lose more to fees than one larger one.",
  },
] as const

export function findRail(id: unknown): DonationRail | null {
  if (typeof id !== "string") return null
  return DONATION_RAILS.find((r) => r.id === id) ?? null
}

// ── Availability ────────────────────────────────────────────────────────────

export interface RailContext {
  hasWallet: boolean
  hasYieldPosition: boolean
  /** Exchange ids with a stored credential that validated. */
  validatedExchanges: string[]
  /** Exchange ids whose key is known to carry withdrawal rights. */
  withdrawalCapableExchanges: string[]
  hasRealizedProfit: boolean
  /** Rails the user's policy has switched on. */
  enabledRails: RailId[]
}

export interface RailAvailability {
  rail: DonationRail
  /** Usable right now. */
  available: boolean
  /** Switched on in policy. A disabled rail is still described, just not usable. */
  enabled: boolean
  /** Requirements that are not met, in the rail's own words. */
  missing: RailRequirement[]
}

/**
 * Which rails can be used right now, and what is missing for the rest.
 *
 * Returns every rail rather than filtering, because "you could also give from
 * your exchange balance once that key is validated" is more useful than a
 * shorter list. A rail the policy has not enabled is reported as
 * `enabled: false` separately from one whose prerequisites are unmet — they
 * need different things from the user.
 */
export function railAvailability(context: RailContext): RailAvailability[] {
  return DONATION_RAILS.map((rail) => {
    const missing: RailRequirement[] = []

    for (const req of rail.requirements) {
      switch (req.code) {
        case "wallet":
          if (!context.hasWallet) missing.push(req)
          break
        case "yield_position":
          if (!context.hasYieldPosition) missing.push(req)
          break
        case "exchange_credential":
          if (context.validatedExchanges.length === 0) missing.push(req)
          break
        case "withdrawal_permission":
          if (context.withdrawalCapableExchanges.length === 0) missing.push(req)
          break
        case "closed_trade":
          if (!context.hasRealizedProfit) missing.push(req)
          break
      }
    }

    const enabled = context.enabledRails.includes(rail.id)
    return { rail, enabled, available: enabled && missing.length === 0, missing }
  })
}

// ── Quoting ─────────────────────────────────────────────────────────────────

export interface RailQuoteInput {
  railId: RailId
  /** The amount being given, before this rail's fees. */
  grossUsd: number
  /**
   * Installments, for a recurring rail. Each one pays its own flat fee, which
   * is the whole reason this is a parameter and not a display detail.
   */
  installments?: number
  /** Exchange the rail draws on, for `exchange_withdraw`. */
  exchangeId?: string | null
}

export interface RailQuote {
  railId: RailId
  label: string
  grossUsd: number
  /** Flat fees across every installment. */
  flatFeeUsd: number
  /** Proportional fees. */
  variableFeeUsd: number
  totalFeeUsd: number
  /** What the charity actually receives. */
  netToCharityUsd: number
  /** Fees as a share of the gift — the number that makes a rail wrong for a size. */
  feeSharePct: number
  installments: number
  settlement: Settlement
  custodian: Custodian
  source: DonationSource
  /** Set when the fee eats a share of the gift that a donor should see first. */
  warning: string | null
}

const CENTS = (n: number) => Math.round(n * 100) / 100

/**
 * Per-exchange withdrawal fee, USD, for a stablecoin withdrawal on a cheap
 * chain. Demo values with a realistic spread — the point is that the rail's
 * cost is the exchange's choice, not the protocol's.
 */
export const EXCHANGE_WITHDRAWAL_FEE_USD: Record<string, number> = {
  kraken: 1.0,
  binance: 1.0,
  bybit: 0.5,
  coinbase: 1.5,
  okx: 0.8,
  kucoin: 1.5,
}

/**
 * Price a donation through a rail.
 *
 * Pure, so a surface can re-quote on every keystroke without a round trip and
 * the server and client agree byte for byte.
 *
 * `warning` fires when fees take more than 2% of the gift. That is a judgement
 * call rather than a rule — the rulebook's dust floor is the hard stop — but a
 * donor sending $10 through a $1.50 exchange withdrawal should be told that 15%
 * of it is going to the exchange before they confirm, not after.
 */
export function quoteRail(input: RailQuoteInput): RailQuote | null {
  const rail = findRail(input.railId)
  if (!rail) return null

  const gross = Math.max(0, input.grossUsd)
  const installments = Math.max(1, Math.floor(input.installments ?? 1))

  const perTransferFlat =
    rail.id === "exchange_withdraw" && input.exchangeId
      ? EXCHANGE_WITHDRAWAL_FEE_USD[input.exchangeId] ?? rail.flatFeeUsd
      : rail.flatFeeUsd

  const flatFeeUsd = CENTS(perTransferFlat * installments)
  const variableFeeUsd = CENTS((gross * rail.feeBps) / 10_000)
  const totalFeeUsd = CENTS(flatFeeUsd + variableFeeUsd)
  const netToCharityUsd = CENTS(Math.max(0, gross - totalFeeUsd))
  const feeSharePct = gross > 0 ? Math.round((totalFeeUsd / gross) * 10_000) / 100 : 0

  let warning: string | null = null
  if (gross > 0 && totalFeeUsd >= gross) {
    warning = `fees of ${totalFeeUsd} would consume the entire ${gross} gift`
  } else if (feeSharePct > 2) {
    warning = `fees take ${feeSharePct}% of this gift; a larger amount or a cheaper rail keeps more of it`
  }

  return {
    railId: rail.id,
    label: rail.label,
    grossUsd: CENTS(gross),
    flatFeeUsd,
    variableFeeUsd,
    totalFeeUsd,
    netToCharityUsd,
    feeSharePct,
    installments,
    settlement: rail.settlement,
    custodian: rail.custodian,
    source: rail.source,
    warning,
  }
}

/**
 * Quote every rail for the same amount, best net-to-charity first.
 *
 * This is the comparison the donor actually wants: not "which rail is cheapest"
 * in the abstract, but "for the amount I am giving, which one delivers most".
 * The answer changes with size, which a static fee table cannot show.
 */
export function compareRails(grossUsd: number, exchangeId?: string | null): RailQuote[] {
  return DONATION_RAILS.map((r) => quoteRail({ railId: r.id, grossUsd, exchangeId }))
    .filter((q): q is RailQuote => q !== null)
    .sort((a, b) => b.netToCharityUsd - a.netToCharityUsd || a.railId.localeCompare(b.railId))
}

export const SETTLEMENT_LABEL: Record<Settlement, string> = {
  instant: "Instant",
  per_harvest: "Each harvest",
  per_closed_trade: "Each closed trade",
  exchange_withdrawal_window: "Exchange withdrawal window",
  per_installment: "Each installment",
}

export const CUSTODIAN_LABEL: Record<Custodian, string> = {
  self: "You hold it",
  protocol: "Protocol holds it",
  exchange: "Exchange holds it",
}
