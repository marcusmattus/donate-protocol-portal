import { NextRequest, NextResponse } from "next/server"
import * as audit from "@/lib/pipeline/audit"
import { currentUserIdAsync } from "@/lib/pipeline/current-user"

/**
 * Audit ledger reader — always scoped to the calling user.
 *
 * `?correlationId=` returns the full ordered trace of one signal, the view that
 * answers "why did this trade happen" end to end. `?verify=1` re-hashes the
 * retained chain.
 *
 * Two cross-user reads used to be possible here and are now closed:
 *
 * 1. `?all=1` dropped the user filter entirely, so an unauthenticated caller
 *    could read every user's audit events — including their Privy DIDs — with
 *    no cookie at all. The flag is gone rather than gated behind a token: a
 *    token is another secret to rotate and leak, and nothing needed the
 *    capability. Chain verification never did, because `verifyChain()` walks
 *    the whole ledger and returns a verdict, not rows.
 *
 * 2. `?correlationId=` filtered on the ID alone, which made the ID itself the
 *    only authorisation. IDs carry 64 bits of entropy so they are not
 *    guessable, but they travel — logs, screenshots, referrers, shared links —
 *    and an ID that escapes should not hand over the trace behind it.
 *
 * `currentUserIdAsync` falls back to the demo identity rather than returning
 * null, so an anonymous caller reads the demo user's events and no one else's.
 * That fallback is what keeps the unauthenticated demo working, and it is why
 * removing `all=1` is sufficient: there is no longer any way to ask this route
 * for rows belonging to somebody else.
 *
 * `stats` remains ledger-wide. It reports per-stage counts and the oldest and
 * newest timestamps — activity volume, carrying no identity and no payload.
 */
export async function GET(req: NextRequest) {
  const url = new URL(req.url)
  const correlationId = url.searchParams.get("correlationId")
  const stage = url.searchParams.get("stage") as audit.AuditStage | null
  const limit = Math.min(500, Number(url.searchParams.get("limit") ?? 100) || 100)

  const userId = await currentUserIdAsync(req)

  if (correlationId) {
    return NextResponse.json({
      correlationId,
      trace: audit.trace(correlationId, userId),
    })
  }

  return NextResponse.json({
    events: audit.list({ userId, stage: stage ?? undefined, limit }),
    stats: audit.ledgerStats(),
    ...(url.searchParams.get("verify") === "1" ? { chain: audit.verifyChain() } : {}),
  })
}
