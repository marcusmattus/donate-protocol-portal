import { NextRequest, NextResponse } from "next/server"
import { currentUserIdAsync, requireUserId } from "@/lib/pipeline/current-user"
import { CHARITIES } from "@/lib/demo-data"
import {
  raisePrompt,
  answerPrompt,
  autoResolve,
  isExpired,
  pendingPrompts,
  lapsedPrompts,
  RESOLVED_BY_NOTE,
  PROMPT_TTL_MS,
  type DonationPrompt,
} from "@/lib/donations/prompt"
import * as prompts from "@/lib/donations/prompt-store"
import { fundPledge, type PledgeViolation } from "@/lib/donations/pledge-pool"
import * as pledges from "@/lib/donations/pledge-store"
import { getPolicy } from "@/lib/rules/store"
import * as ledger from "@/lib/donations/ledger"
import * as audit from "@/lib/pipeline/audit"

/**
 * The per-trade donation prompt: "this one made money; how much goes over?"
 *
 *   GET  — this caller's prompts, pending first, plus what has lapsed
 *   POST — raise one for a closed trade, answer one, or sweep the lapsed
 *
 * ## Answering is what opens a bag
 *
 * An answered prompt funds a pledge in the pool from `realized_profit`. That is
 * the whole point of the surface: the prompt is how profit becomes
 * charity-bound money, and the pool is where it then lives. The pledge carries
 * the prompt's correlation id, so the terminal shows one journey from the trade
 * to the bag.
 *
 * ## The sweep is explicit, and that is deliberate
 *
 * An unanswered prompt settles at the pledged floor — silence resolves to the
 * promise, not to nothing. Something has to notice the window closed.
 *
 * Two tempting designs were rejected. Sweeping inside `GET` would make a read
 * mutate state, and worse, would mean the pledged floor only ever applies when
 * somebody happens to look — the promise would depend on traffic. Sweeping
 * inside `answer` would only ever catch prompts for users already active.
 *
 * So `action: "sweep"` is explicit and stands in for the scheduled job a real
 * deployment needs. `GET` reports `lapsed` without settling it, so the gap
 * between "should have settled" and "has settled" is visible rather than
 * quietly papered over. `sweepNote` in the response says this out loud.
 */

export const dynamic = "force-dynamic"

const ACTIONS = ["raise", "answer", "sweep"] as const
type PromptAction = (typeof ACTIONS)[number]

const SWEEP_NOTE =
  "An unanswered prompt settles at your pledged minimum, but something has to notice the window closed. This build has no scheduler, so `lapsed` is reported here and settled only when a sweep is requested. A real deployment runs that sweep on a timer."

function view(p: DonationPrompt, now: number) {
  return {
    ...p,
    expired: isExpired(p, now),
    msUntilExpiry: Math.max(p.expiresAt - now, 0),
    resolvedByNote: p.resolvedBy ? RESOLVED_BY_NOTE[p.resolvedBy] : null,
  }
}

function conditionalPolicyOf(userId: string, now: number) {
  const policy = getPolicy(userId)
  return {
    pledgedMinRatePct: policy.pledgedMinRatePct,
    maxDailyDonationUsd: policy.maxDailyDonationUsd,
    donatedTodayUsd: ledger.donatedTodayUsd(userId, now),
  }
}

function refusal(violations: PledgeViolation[], status = 422) {
  return NextResponse.json(
    { error: violations.find((v) => v.severity === "block")?.detail ?? "refused", violations },
    { status }
  )
}

export async function GET(req: NextRequest) {
  const userId = await currentUserIdAsync(req)
  const now = Date.now()
  const mine = prompts.listPrompts(userId)

  return NextResponse.json({
    userId,
    prompts: mine.map((p) => view(p, now)),
    pending: pendingPrompts(mine).map((p) => view(p, now)),
    /** Reported, not settled. See the header. */
    lapsed: lapsedPrompts(mine, now).map((p) => view(p, now)),
    policy: conditionalPolicyOf(userId, now),
    ttlMs: PROMPT_TTL_MS,
    sweepNote: SWEEP_NOTE,
    storage: prompts.storageNote(),
    floorNote:
      "Your pledged minimum is the rate that applies if you never answer. You can always give more than you pledged, never less.",
  })
}

export async function POST(req: NextRequest) {
  const userId = await requireUserId(req)
  if (!userId) {
    return NextResponse.json({ error: "sign in to answer a donation prompt" }, { status: 401 })
  }

  let body: Record<string, unknown>
  try {
    body = (await req.json()) as Record<string, unknown>
  } catch {
    return NextResponse.json({ error: "body must be JSON" }, { status: 400 })
  }

  const action = body.action as PromptAction
  if (!ACTIONS.includes(action)) {
    return NextResponse.json({ error: `action must be one of ${ACTIONS.join(", ")}` }, { status: 400 })
  }

  const now = Date.now()
  const policy = conditionalPolicyOf(userId, now)

  // ── raise ──────────────────────────────────────────────────────────
  if (action === "raise") {
    const tradeId = String(body.tradeId ?? "")
    if (!tradeId) {
      return NextResponse.json({ error: "tradeId is required" }, { status: 400 })
    }

    const charityId = String(body.charityId ?? "")
    const charity = CHARITIES.find((c) => c.id === charityId)
    if (!charity) {
      return NextResponse.json({ error: "unknown charity" }, { status: 400 })
    }
    if (!charity.verified) {
      return refusal([
        {
          code: "verified_charity_only",
          detail: `${charity.name} is not a verified charity, so a prompt cannot route profit to it.`,
          origin: "invariant",
          severity: "block",
        },
      ])
    }

    // A trade closes once, so it gets one question. Checked against every
    // state: an answered prompt must not be able to spawn a second one and
    // pledge twice from the same profit.
    const already = prompts.findForTrade(userId, tradeId)
    if (already) {
      return refusal([
        {
          code: "one_prompt_per_trade",
          detail: `Trade ${tradeId} already has a prompt (${already.state}). One closed trade asks once.`,
          origin: "invariant",
          severity: "block",
        },
      ])
    }

    const correlationId = audit.newCorrelationId("ask")
    const { prompt, violations } = raisePrompt({
      id: prompts.nextPromptId(tradeId, now),
      userId,
      tradeId,
      charityId,
      profitUsd: Number(body.profitUsd ?? 0),
      // Required rather than defaulted: expected profit must not raise a
      // prompt, and a caller that omits the basis should be refused, not
      // quietly treated as realized.
      basis: body.basis === "realized" ? "realized" : "expected",
      policy,
      terms: (body.terms as never) ?? null,
      correlationId,
      now,
    })

    if (!prompt) {
      audit.append({
        correlationId, stage: "donation", outcome: "rejected", userId,
        summary: `donation prompt not raised: ${violations.find((v) => v.severity === "block")?.detail ?? "refused"}`,
        detail: { action, tradeId, violations },
      })
      return refusal(violations)
    }

    prompts.savePrompt(prompt)
    audit.append({
      correlationId, stage: "donation", outcome: "ok", userId,
      summary: `asked how much of $${prompt.profitUsd} from ${tradeId} goes to ${charity.name}`,
      detail: { action, promptId: prompt.id, floorRatePct: prompt.floorRatePct, expiresAt: prompt.expiresAt },
    })
    return NextResponse.json({ prompt: view(prompt, now), violations, sweepNote: SWEEP_NOTE })
  }

  // ── answer ─────────────────────────────────────────────────────────
  if (action === "answer") {
    const existing = prompts.getPrompt(String(body.promptId ?? ""))
    if (!existing || existing.userId !== userId) {
      return NextResponse.json({ error: "prompt not found" }, { status: 404 })
    }

    const { prompt, violations } = answerPrompt(existing, Number(body.ratePct ?? 0), now)
    if (violations.some((v) => v.severity === "block")) return refusal(violations)

    prompts.savePrompt(prompt)
    const funded = fundAPledgeFor(prompt, userId, now)

    audit.append({
      correlationId: prompt.correlationId, stage: "donation", outcome: "ok", userId,
      summary: `chose ${prompt.chosenRatePct}% of ${prompt.tradeId} — $${prompt.pledgeUsd} earmarked, still at risk`,
      detail: { action, promptId: prompt.id, pledgeId: funded.pledgeId, resolvedBy: prompt.resolvedBy },
    })
    return NextResponse.json({
      prompt: view(prompt, now),
      violations: [...violations, ...funded.violations],
      pledgeId: funded.pledgeId,
    })
  }

  // ── sweep ──────────────────────────────────────────────────────────
  const due = lapsedPrompts(prompts.listPrompts(userId), now)
  const settled: unknown[] = []
  for (const p of due) {
    const { prompt, violations } = autoResolve(p, now)
    if (violations.some((v) => v.severity === "block")) continue
    prompts.savePrompt(prompt)
    const funded = fundAPledgeFor(prompt, userId, now)
    audit.append({
      correlationId: prompt.correlationId, stage: "donation", outcome: "ok", userId,
      summary: `prompt for ${prompt.tradeId} lapsed; settled at the pledged ${prompt.floorRatePct}% — $${prompt.pledgeUsd} earmarked`,
      detail: { action: "sweep", promptId: prompt.id, pledgeId: funded.pledgeId, resolvedBy: "pledge_floor" },
    })
    settled.push({ prompt: view(prompt, now), pledgeId: funded.pledgeId })
  }

  return NextResponse.json({ swept: settled.length, settled, sweepNote: SWEEP_NOTE })
}

/**
 * Turn a resolved prompt into a bag in the pledge pool.
 *
 * The source is `realized_profit` and not taken from the request: a prompt only
 * ever exists for a closed trade's realized profit, so anything else would be a
 * contradiction the pool would refuse anyway.
 */
function fundAPledgeFor(
  prompt: DonationPrompt,
  userId: string,
  now: number
): { pledgeId: string | null; violations: PledgeViolation[] } {
  if (!prompt.pledgeUsd || prompt.pledgeUsd <= 0) {
    return { pledgeId: null, violations: [] }
  }
  const { pledge, violations } = fundPledge({
    id: pledges.nextPledgeId(userId, now),
    userId,
    charityId: prompt.charityId,
    amountUsd: prompt.pledgeUsd,
    source: "realized_profit",
    originTradeId: prompt.tradeId,
    correlationId: prompt.correlationId,
    now,
  })
  if (!pledge) return { pledgeId: null, violations }
  pledges.savePledge(pledge)
  return { pledgeId: pledge.id, violations }
}
