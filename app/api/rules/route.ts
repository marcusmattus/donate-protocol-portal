import { NextRequest, NextResponse } from "next/server"
import { currentUserIdAsync, requireUserId } from "@/lib/pipeline/current-user"
import {
  INVARIANTS,
  POLICY_BOUNDS,
  type TradingDonationPolicy,
} from "@/lib/rules/trading-donation"
import { DONATION_RAILS } from "@/lib/donations/rails"
import { getPolicy, resetPolicy, storageNote, updatePolicy } from "@/lib/rules/store"
import * as audit from "@/lib/pipeline/audit"

/**
 * Base rules for trading and donation.
 *
 *   GET    — the invariants, this user's policy, and the bounds a form must respect
 *   PUT    — update the policy, returning every clamp that was applied
 *   DELETE — back to the defaults
 *
 * ## Why GET and PUT authenticate differently
 *
 * GET falls back to the demo identity, because the rulebook is the most useful
 * thing on the site to read without an account — it is the protocol's promise to
 * a donor, and hiding it behind a login would be backwards.
 *
 * PUT requires a verified session. Without that, an anonymous visitor could
 * widen the shared demo user's caps, and the next visitor would inherit the
 * looser policy without having chosen it. Nothing executes for real in this
 * build, so the blast radius today is a paper trade — but a settings surface
 * that anyone can loosen is the wrong shape to grow a live executor onto.
 *
 * ## Clamps are returned, not hidden
 *
 * A submitted value out of bounds is clamped and reported in `corrections`
 * rather than rejected. A form that 400s on one bad field discards the user's
 * other edits; a clamp that is named in the response is strictly more useful.
 * The caller is expected to surface them — `app/dashboard/rules` does.
 */

export const dynamic = "force-dynamic"

function payload(userId: string, policy: TradingDonationPolicy) {
  return {
    userId,
    policy,
    // The non-negotiable tier, shipped alongside the dials so a surface can
    // show which rules the user cannot touch and why.
    invariants: INVARIANTS,
    bounds: POLICY_BOUNDS,
    rails: DONATION_RAILS.map((r) => ({
      id: r.id,
      label: r.label,
      source: r.source,
      needsExchange: r.needsExchange,
    })),
    storage: storageNote(),
  }
}

export async function GET(req: NextRequest) {
  const userId = await currentUserIdAsync(req)
  return NextResponse.json(payload(userId, getPolicy(userId)))
}

export async function PUT(req: NextRequest) {
  const userId = await requireUserId(req)
  if (!userId) {
    return NextResponse.json({ error: "sign in to change your trading and donation rules" }, { status: 401 })
  }

  let body: unknown
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: "body must be JSON" }, { status: 400 })
  }
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return NextResponse.json({ error: "body must be a JSON object" }, { status: 400 })
  }

  const { policy, corrections } = updatePolicy(userId, body as Partial<TradingDonationPolicy>)

  audit.append({
    correlationId: `policy_${Date.now().toString(36)}`,
    stage: "strategy",
    outcome: corrections.length ? "degraded" : "ok",
    userId,
    summary: `trading/donation policy updated${corrections.length ? ` with ${corrections.length} clamped field(s)` : ""}`,
    detail: {
      // The whole policy, so the ledger can answer "what were the rules at the
      // time" for any decision that cites this correlation id.
      policy,
      corrections,
    },
  })

  return NextResponse.json({ ...payload(userId, policy), corrections })
}

export async function DELETE(req: NextRequest) {
  const userId = await requireUserId(req)
  if (!userId) {
    return NextResponse.json({ error: "sign in to change your trading and donation rules" }, { status: 401 })
  }
  const policy = resetPolicy(userId)
  audit.append({
    correlationId: `policy_${Date.now().toString(36)}`,
    stage: "strategy",
    outcome: "ok",
    userId,
    summary: "trading/donation policy reset to the defaults",
    detail: { policy },
  })
  return NextResponse.json({ ...payload(userId, policy), corrections: [] })
}
