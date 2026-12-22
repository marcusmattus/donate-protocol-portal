import { NextRequest, NextResponse } from "next/server"
import { currentUserIdAsync, requireUserId } from "@/lib/pipeline/current-user"
import { CHARITIES } from "@/lib/demo-data"
import {
  fundPledge,
  evaluateRestake,
  openRestake,
  settleRestake,
  lockPledge,
  settlePledge,
  pledgeTotals,
  countsAsDonated,
  PLEDGE_STATE_LABEL,
  RESTAKE_POLICY_BOUNDS,
  type Pledge,
  type PledgeSource,
  type PledgeViolation,
} from "@/lib/donations/pledge-pool"
import * as pledges from "@/lib/donations/pledge-store"
import { getPolicy } from "@/lib/rules/store"
import * as audit from "@/lib/pipeline/audit"

/**
 * The pledge pool — charity-bound money that has not settled yet.
 *
 *   GET  — this user's bags, split by state, with the dials that govern them
 *   POST — fund a bag, let it ride, resolve the ride, lock it, settle it
 *
 * ## Why the states are returned separately
 *
 * There is no "total donated" field in this response. `pledge_at_risk_is_never_donated`
 * makes the reporting boundary an invariant, so the API refuses to hand a caller
 * one number it could print next to the word "donated". A surface has to pick
 * `settledUsd` deliberately, which is the only figure that means a charity
 * actually has the money.
 *
 * ## The trade outcome is supplied by the caller, and that is a simulation
 *
 * `action: "resolve"` takes `pnlUsd` from the request body. In a system with
 * live execution that would be indefensible — a caller could report a win that
 * never happened and inflate a bag. It is acceptable here only because nothing
 * on this branch executes: `LIVE_EXECUTION_WIRED` is false, every rail settles
 * as `simulated`, and the pool exists to model the mechanic rather than to move
 * money. The response says so in `outcomeSource` rather than leaving a reader
 * to assume the figure was observed.
 *
 * Before live execution, `resolve` must read the P&L from the execution layer
 * against the originating intent, and this endpoint should stop accepting it
 * from the body at all.
 */

export const dynamic = "force-dynamic"

/** Stated in the response rather than implied, per the note above. */
const OUTCOME_SOURCE = "client_supplied_simulation" as const

type PledgeAction = "fund" | "restake" | "resolve" | "lock" | "settle"

const ACTIONS: readonly PledgeAction[] = ["fund", "restake", "resolve", "lock", "settle"]

function view(p: Pledge) {
  return {
    ...p,
    stateLabel: PLEDGE_STATE_LABEL[p.state],
    /** Explicit, so no surface has to infer it from the state string. */
    countsAsDonated: countsAsDonated(p.state),
    /** How much the bag has grown or shrunk since it was opened. */
    compoundedUsd: Math.round((p.amountUsd - p.originalAmountUsd) * 100) / 100,
  }
}

function restakePolicyOf(userId: string) {
  const policy = getPolicy(userId)
  return {
    allowPledgeRestake: policy.allowPledgeRestake,
    maxRestakeCount: policy.maxRestakeCount,
    maxPledgeAtRiskPct: policy.maxPledgeAtRiskPct,
  }
}

export async function GET(req: NextRequest) {
  const userId = await currentUserIdAsync(req)
  const mine = pledges.listPledges(userId)

  return NextResponse.json({
    userId,
    pledges: mine.map(view),
    totals: pledgeTotals(mine),
    restakePolicy: restakePolicyOf(userId),
    bounds: RESTAKE_POLICY_BOUNDS,
    stateLabels: PLEDGE_STATE_LABEL,
    storage: pledges.storageNote(),
    outcomeSource: OUTCOME_SOURCE,
    /** Repeated here so a client never has to hardcode the honesty rule. */
    reporting:
      "Only settledUsd means the charity has the money. A pledged amount is still at risk and is never reported as donated.",
  })
}

function refusal(violations: PledgeViolation[], status = 422) {
  return NextResponse.json(
    {
      error: violations.find((v) => v.severity === "block")?.detail ?? "refused",
      violations,
    },
    { status }
  )
}

export async function POST(req: NextRequest) {
  const userId = await requireUserId(req)
  if (!userId) {
    return NextResponse.json({ error: "sign in to manage a pledge" }, { status: 401 })
  }

  let body: Record<string, unknown>
  try {
    body = (await req.json()) as Record<string, unknown>
  } catch {
    return NextResponse.json({ error: "body must be JSON" }, { status: 400 })
  }
  if (!body || typeof body !== "object") {
    return NextResponse.json({ error: "body must be a JSON object" }, { status: 400 })
  }

  const action = body.action as PledgeAction
  if (!ACTIONS.includes(action)) {
    return NextResponse.json(
      { error: `action must be one of ${ACTIONS.join(", ")}` },
      { status: 400 }
    )
  }

  const now = Date.now()
  const policy = restakePolicyOf(userId)

  // ── fund ───────────────────────────────────────────────────────────
  if (action === "fund") {
    const charityId = String(body.charityId ?? "")
    const charity = CHARITIES.find((c) => c.id === charityId)
    if (!charity) {
      return NextResponse.json({ error: "unknown charity" }, { status: 400 })
    }
    // `verified_charity_only` is an invariant, so it is checked here and not
    // left to the pool, which has no charity registry of its own.
    if (!charity.verified) {
      return refusal([
        {
          code: "verified_charity_only",
          detail: `${charity.name} is not a verified charity, so it cannot receive a pledge.`,
          origin: "invariant",
          severity: "block",
        },
      ])
    }

    const correlationId = audit.newCorrelationId("pledge")
    const { pledge, violations } = fundPledge({
      id: pledges.nextPledgeId(userId, now),
      userId,
      charityId,
      amountUsd: Number(body.amountUsd ?? 0),
      // Taken from the body but validated by the pool, which refuses anything
      // outside yield / realized_profit regardless of what arrives.
      source: (body.source as PledgeSource) ?? "realized_profit",
      originTradeId: String(body.originTradeId ?? "manual"),
      correlationId,
      now,
    })

    if (!pledge) {
      audit.append({
        correlationId,
        stage: "donation",
        outcome: "rejected",
        userId,
        // Names the blocker in the summary itself: the audit trail and the
        // agent terminal both read the summary, and "pledge refused" with the
        // reason buried in `detail` is not a decision anyone can defend from a
        // glance.
        summary: `pledge refused: ${violations.find((v) => v.severity === "block")?.detail ?? "the rules declined it"}`,
        detail: { action, charityId, violations },
      })
      return refusal(violations)
    }

    pledges.savePledge(pledge)
    audit.append({
      correlationId,
      stage: "donation",
      outcome: "ok",
      userId,
      summary: `pledged $${pledge.amountUsd} to ${charity.name}, still at risk`,
      detail: { action, pledgeId: pledge.id, source: pledge.source, state: pledge.state },
    })
    return NextResponse.json({ pledge: view(pledge), violations, restakePolicy: policy })
  }

  // Every other action needs an existing bag that belongs to this user.
  const pledgeId = String(body.pledgeId ?? "")
  const existing = pledges.getPledge(pledgeId)
  if (!existing || existing.userId !== userId) {
    // Same answer either way, so this cannot be used to probe for other
    // people's pledge ids.
    return NextResponse.json({ error: "pledge not found" }, { status: 404 })
  }

  // ── restake ────────────────────────────────────────────────────────
  if (action === "restake") {
    const verdict = evaluateRestake({
      pledge: existing,
      stakeUsd: Number(body.stakeUsd ?? 0),
      policy,
    })

    if (!verdict.allowed) {
      audit.append({
        correlationId: existing.correlationId,
        stage: "donation",
        outcome: "rejected",
        userId,
        summary: `re-stake refused: ${verdict.violations.find((v) => v.severity === "block")?.detail ?? "the rules declined it"}`,
        detail: { action, pledgeId, violations: verdict.violations },
      })
      return refusal(verdict.violations)
    }

    const riding = pledges.savePledge(openRestake(existing, verdict.approvedStakeUsd))
    audit.append({
      correlationId: existing.correlationId,
      stage: "donation",
      outcome: "ok",
      userId,
      summary: `$${verdict.approvedStakeUsd} of a charity bag is riding on another trade`,
      detail: { action, pledgeId, approvedStakeUsd: verdict.approvedStakeUsd },
    })
    return NextResponse.json({
      pledge: view(riding),
      violations: verdict.violations,
      approvedStakeUsd: verdict.approvedStakeUsd,
      restakePolicy: policy,
    })
  }

  // ── resolve ────────────────────────────────────────────────────────
  if (action === "resolve") {
    if (existing.atRiskUsd <= 0) {
      return refusal([
        {
          code: "nothing_riding",
          detail: "This bag has no open stake to resolve.",
          origin: "invariant",
          severity: "block",
        },
      ])
    }

    const { pledge, violations } = settleRestake(existing, {
      stakedUsd: existing.atRiskUsd,
      pnlUsd: Number(body.pnlUsd ?? 0),
    })
    pledges.savePledge(pledge)

    audit.append({
      correlationId: existing.correlationId,
      stage: "donation",
      outcome: "ok",
      userId,
      summary: `re-stake resolved; bag is now $${pledge.amountUsd}`,
      detail: {
        action,
        pledgeId,
        pnlUsd: Number(body.pnlUsd ?? 0),
        outcomeSource: OUTCOME_SOURCE,
        amountUsd: pledge.amountUsd,
      },
    })
    return NextResponse.json({
      pledge: view(pledge),
      violations,
      outcomeSource: OUTCOME_SOURCE,
      restakePolicy: policy,
    })
  }

  // ── lock ───────────────────────────────────────────────────────────
  if (action === "lock") {
    const { pledge, violations } = lockPledge(existing, now)
    if (violations.some((v) => v.severity === "block")) return refusal(violations)

    pledges.savePledge(pledge)
    audit.append({
      correlationId: existing.correlationId,
      stage: "donation",
      outcome: "ok",
      userId,
      summary: `$${pledge.amountUsd} locked for the charity; it can no longer be put at risk`,
      detail: { action, pledgeId, amountUsd: pledge.amountUsd },
    })
    return NextResponse.json({ pledge: view(pledge), violations, restakePolicy: policy })
  }

  // ── settle ─────────────────────────────────────────────────────────
  const { pledge, violations } = settlePledge(existing, now)
  if (violations.some((v) => v.severity === "block")) return refusal(violations)

  pledges.savePledge(pledge)
  audit.append({
    correlationId: existing.correlationId,
    stage: "donation",
    outcome: "ok",
    userId,
    summary: `$${pledge.amountUsd} settled to the charity (simulated)`,
    detail: { action, pledgeId, amountUsd: pledge.amountUsd, settlement: "simulated" },
  })
  return NextResponse.json({
    pledge: view(pledge),
    violations,
    settlement: "simulated",
    restakePolicy: policy,
  })
}
