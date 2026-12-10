import { NextRequest, NextResponse } from "next/server"
import { currentUserIdAsync, requireUserId } from "@/lib/pipeline/current-user"
import { CHARITIES } from "@/lib/demo-data"
import {
  CUSTODIAN_LABEL,
  DONATION_RAILS,
  FEES_ARE_ESTIMATES,
  SETTLEMENT_LABEL,
  compareRails,
  findRail,
  quoteRail,
} from "@/lib/donations/rails"
import * as ledger from "@/lib/donations/ledger"
import { evaluateDonation, type DonationSource } from "@/lib/rules/trading-donation"
import { getPolicy } from "@/lib/rules/store"
import { railAvailability } from "@/lib/donations/rails"
import { listConnections } from "@/lib/exchanges/store"
import { generateDemoTx } from "@/lib/solana"
import * as audit from "@/lib/pipeline/audit"

/**
 * Donation rails — several ways to give, priced against each other.
 *
 *   GET  — every rail, what it costs at a given amount, and what is missing to use it
 *   POST — route a donation through one rail, rule-checked and recorded
 *
 * ## Nothing settles on a chain here
 *
 * POST evaluates the rules, writes the ledger and the audit trail, and mints a
 * simulated reference. It does not sign a Solana transaction and it does not
 * call an exchange withdrawal endpoint. That is stated in every response as
 * `settled: "simulated"` rather than left for the reader to infer, because a
 * receipt that looks real and is not is the one failure mode that would cost a
 * donor actual trust.
 *
 * The rule checks are not simulated. They run exactly as they would against a
 * real transfer, which is the point of doing them here: the day a signer is
 * wired in, the gate it has to pass through has already been exercised.
 *
 * ## Why POST needs a session but GET does not
 *
 * GET is a price comparison and reads the demo identity happily. POST writes to
 * the donation ledger, and the ledger is what the daily cap is checked against
 * — letting an anonymous caller fill the demo user's ledger would let them
 * exhaust a cap for whoever came next.
 */

export const dynamic = "force-dynamic"

const MAX_AMOUNT_USD = 10_000_000
const MAX_INSTALLMENTS = 365

const SOURCES: DonationSource[] = ["gift", "yield", "realized_profit", "managed_principal"]

/** Exchange ids whose stored credential has actually been validated. */
async function validatedExchanges(userId: string): Promise<string[]> {
  try {
    const rows = await listConnections(userId)
    return Array.from(
      new Set(rows.filter((r) => r.validation?.status === "valid").map((r) => r.exchange))
    )
  } catch {
    // A storage failure must not read as "this credential is fine". An empty
    // list means no rail that needs an exchange will be marked available.
    return []
  }
}

export async function GET(req: NextRequest) {
  const userId = await currentUserIdAsync(req)
  const policy = getPolicy(userId)

  const amountParam = Number(req.nextUrl.searchParams.get("amountUsd"))
  const amountUsd = Number.isFinite(amountParam) && amountParam > 0 ? Math.min(amountParam, MAX_AMOUNT_USD) : 100
  const exchangeId = req.nextUrl.searchParams.get("exchangeId")

  const validated = await validatedExchanges(userId)
  const totals = ledger.totalsByRail(userId)

  const availability = railAvailability({
    hasWallet: true,
    // The ramp is projected rather than held as a position in this build, so a
    // yield rail is offered as configurable. Said plainly rather than faked as
    // an open position.
    hasYieldPosition: true,
    validatedExchanges: validated,
    // No code reads an API key's permission bits, so withdrawal capability is
    // unknown rather than assumed. Unknown is treated as absent.
    withdrawalCapableExchanges: [],
    hasRealizedProfit: totals.length > 0,
    enabledRails: policy.allowedRails,
  })

  return NextResponse.json({
    amountUsd,
    rails: availability.map((a) => ({
      ...a,
      quote: quoteRail({ railId: a.rail.id, grossUsd: amountUsd, exchangeId }),
      settlementLabel: SETTLEMENT_LABEL[a.rail.settlement],
      custodianLabel: CUSTODIAN_LABEL[a.rail.custodian],
    })),
    /** Same amount across every rail, best net-to-charity first. */
    ranked: compareRails(amountUsd, exchangeId),
    enabledRails: policy.allowedRails,
    donatedTodayUsd: ledger.donatedTodayUsd(userId),
    dailyCapUsd: policy.maxDailyDonationUsd,
    minDonationUsd: policy.minDonationUsd,
    deferredBalanceUsd: ledger.deferredBalanceUsd(userId),
    totalsByRail: totals,
    validatedExchanges: validated,
    feesAreEstimates: FEES_ARE_ESTIMATES,
    settlement: "simulated" as const,
    storage: ledger.storageNote(),
  })
}

export async function POST(req: NextRequest) {
  const userId = await requireUserId(req)
  if (!userId) {
    return NextResponse.json({ error: "sign in to route a donation" }, { status: 401 })
  }

  let body: Record<string, unknown>
  try {
    body = (await req.json()) as Record<string, unknown>
  } catch {
    return NextResponse.json({ error: "body must be JSON" }, { status: 400 })
  }

  const rail = findRail(body.railId)
  if (!rail) {
    return NextResponse.json(
      { error: "unknown rail", rails: DONATION_RAILS.map((r) => r.id) },
      { status: 400 }
    )
  }

  const amountUsd = Number(body.amountUsd)
  if (!Number.isFinite(amountUsd) || amountUsd <= 0 || amountUsd > MAX_AMOUNT_USD) {
    return NextResponse.json({ error: "amountUsd must be a positive number" }, { status: 400 })
  }

  const installmentsRaw = body.installments === undefined ? 1 : Number(body.installments)
  if (!Number.isFinite(installmentsRaw) || installmentsRaw < 1 || installmentsRaw > MAX_INSTALLMENTS) {
    return NextResponse.json(
      { error: `installments must be between 1 and ${MAX_INSTALLMENTS}` },
      { status: 400 }
    )
  }
  const installments = Math.floor(installmentsRaw)

  const charity = CHARITIES.find((c) => c.id === body.charityId)
  if (!charity) {
    return NextResponse.json({ error: "unknown charity" }, { status: 400 })
  }

  // The source defaults to the rail's own declared source rather than to
  // whatever the caller sends. A caller cannot relabel a yield_stream donation
  // as a gift to slip past the source policy.
  const requested = typeof body.source === "string" ? (body.source as DonationSource) : undefined
  if (requested !== undefined && !SOURCES.includes(requested)) {
    return NextResponse.json({ error: "unknown donation source" }, { status: 400 })
  }
  const source: DonationSource = rail.source

  const exchangeId = rail.needsExchange
    ? typeof body.exchangeId === "string" && body.exchangeId.trim()
      ? body.exchangeId.trim().toLowerCase()
      : null
    : null
  if (rail.needsExchange && !exchangeId) {
    return NextResponse.json({ error: `the ${rail.id} rail needs an exchangeId` }, { status: 400 })
  }

  const policy = getPolicy(userId)
  const validated = await validatedExchanges(userId)
  const credentialValidated = exchangeId ? validated.includes(exchangeId) : null

  const quote = quoteRail({ railId: rail.id, grossUsd: amountUsd, installments, exchangeId })
  if (!quote) {
    return NextResponse.json({ error: "rail could not be quoted" }, { status: 400 })
  }

  const verdict = evaluateDonation(
    {
      railId: rail.id,
      amountUsd,
      source,
      charityId: charity.id,
      charityVerified: charity.verified,
      donatedTodayUsd: ledger.donatedTodayUsd(userId),
      exchangeId,
      credentialValidated,
    },
    policy
  )

  const correlationId = `don_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`

  if (verdict.decision === "block") {
    audit.append({
      correlationId,
      stage: "donation",
      outcome: "rejected",
      userId,
      summary: `donation of ${amountUsd} via ${rail.id} to ${charity.id} refused by the rulebook`,
      detail: {
        railId: rail.id,
        amountUsd,
        source,
        charityId: charity.id,
        violations: verdict.violations,
      },
    })
    // 422, not 400: the request was well-formed and the rules refused it. The
    // caller needs to tell those apart to know whether to fix the input or the
    // policy.
    return NextResponse.json(
      { ok: false, error: "refused by the rulebook", verdict, quote, rail: rail.id },
      { status: 422 }
    )
  }

  // Re-quote at the approved amount, which the daily cap may have reduced.
  const finalQuote =
    verdict.approvedAmountUsd === amountUsd
      ? quote
      : quoteRail({ railId: rail.id, grossUsd: verdict.approvedAmountUsd, installments, exchangeId }) ?? quote

  const row = ledger.record({
    userId,
    railId: rail.id,
    charityId: charity.id,
    grossUsd: verdict.approvedAmountUsd,
    netUsd: finalQuote.netToCharityUsd,
    feeUsd: finalQuote.totalFeeUsd,
    source,
    deferred: verdict.deferred,
    correlationId,
    reference: generateDemoTx("Dn"),
  })

  audit.append({
    correlationId,
    stage: "donation",
    outcome: verdict.deferred ? "degraded" : "ok",
    userId,
    summary: verdict.deferred
      ? `donation of ${verdict.approvedAmountUsd} via ${rail.id} accrued below the ${policy.minDonationUsd} floor`
      : `donation of ${verdict.approvedAmountUsd} via ${rail.id} routed to ${charity.id}`,
    detail: {
      railId: rail.id,
      source,
      charityId: charity.id,
      charityWallet: charity.wallet,
      grossUsd: verdict.approvedAmountUsd,
      netUsd: finalQuote.netToCharityUsd,
      feeUsd: finalQuote.totalFeeUsd,
      deferred: verdict.deferred,
      violations: verdict.violations,
      settlement: "simulated",
    },
  })

  return NextResponse.json({
    ok: true,
    receipt: {
      id: row.id,
      reference: row.reference,
      correlationId,
      railId: rail.id,
      railLabel: rail.label,
      charity: { id: charity.id, name: charity.name, wallet: charity.wallet },
      grossUsd: row.grossUsd,
      netUsd: row.netUsd,
      feeUsd: row.feeUsd,
      source,
      deferred: row.deferred,
      settlementLabel: SETTLEMENT_LABEL[rail.settlement],
      at: row.at,
    },
    verdict,
    quote: finalQuote,
    donatedTodayUsd: ledger.donatedTodayUsd(userId),
    dailyCapUsd: policy.maxDailyDonationUsd,
    /** Nothing was broadcast. Said in the response, not only in the docs. */
    settled: "simulated" as const,
  })
}
