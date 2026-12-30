import { NextRequest, NextResponse } from "next/server"
import * as audit from "@/lib/pipeline/audit"
import { currentUserIdAsync } from "@/lib/pipeline/current-user"
import {
  groupTraces,
  scanTraces,
  terminalStats,
  refusalsByStage,
  stageRole,
  DECISION_PATH,
  INGRESS_STAGES,
  SUPPORTING_STAGES,
  STAGE_LABEL,
  DISPOSITION_NOTE,
  STALL_MS,
  type TraceDisposition,
  type TraceFilter,
} from "@/lib/pipeline/trace"

/**
 * The agent terminal's data: the audit ledger read as journeys.
 *
 *   GET /api/terminal — this caller's traces, with counts and a chain check
 *
 * ## Scoped to the caller, with no escape hatch
 *
 * This route has no "show everything" escape hatch, and neither does
 * `/api/audit` any more — it used to accept `?all=1`, which dropped the user
 * filter and returned every user's events to an unauthenticated caller; that
 * flag has since been removed. A terminal is a monitoring surface, so the
 * temptation to add such a view is real — but an audit summary names users,
 * markets and amounts, and there is no operator role in this codebase to gate
 * one behind. Until there is, the honest default is that a caller sees their
 * own agent and nothing else, and `scope` says so in the response rather than
 * leaving it implied.
 *
 * ## The chain check is the scan, not decoration
 *
 * `chain` re-hashes the retained ledger. It is the one thing in this response a
 * caller cannot work out from the traces themselves, and a broken chain means
 * the record of every trace above it is untrustworthy — so it is returned on
 * every request rather than behind a flag.
 */

export const dynamic = "force-dynamic"

const DISPOSITIONS: readonly string[] = ["any", "running", "completed", "refused", "broken"]

export async function GET(req: NextRequest) {
  const url = new URL(req.url)
  const userId = await currentUserIdAsync(req)

  const rawDisposition = url.searchParams.get("disposition")
  const disposition =
    rawDisposition && DISPOSITIONS.includes(rawDisposition)
      ? (rawDisposition as TraceDisposition | "any")
      : undefined

  const rawStage = url.searchParams.get("stage")
  const stage =
    rawStage && (STAGE_LABEL as Record<string, string>)[rawStage]
      ? (rawStage as audit.AuditStage)
      : undefined

  const filter: TraceFilter = {
    disposition,
    stage,
    text: url.searchParams.get("q") ?? undefined,
    troubleOnly: url.searchParams.get("trouble") === "1",
  }

  // Pull a generous window of this user's events, then group. The limit is on
  // events rather than traces because a trace is only whole once all of its
  // events are in hand — slicing traces would silently truncate journeys and
  // make a complete one look broken.
  const limit = Math.min(2_000, Number(url.searchParams.get("limit") ?? 600) || 600)
  const events = audit.list({ userId, limit })

  const now = Date.now()
  const all = groupTraces(events, { now })
  const traces = scanTraces(all, filter)

  return NextResponse.json({
    scope: {
      userId,
      note: "Only this caller's own traces. There is no all-users view, because an audit summary names users, markets and amounts and this codebase has no operator role to gate one behind.",
    },
    traces,
    /** Counts over the filtered set, so the header matches what is listed. */
    stats: terminalStats(traces),
    /** And over everything, so a filter cannot hide the broken ones. */
    statsUnfiltered: terminalStats(all),
    refusals: refusalsByStage(traces),
    chain: audit.verifyChain(),
    ledger: audit.ledgerStats(),
    filter: { ...filter, applied: traces.length !== all.length },
    stages: {
      decisionPath: DECISION_PATH,
      ingress: INGRESS_STAGES,
      supporting: SUPPORTING_STAGES,
      labels: STAGE_LABEL,
      roles: Object.fromEntries(
        Object.keys(STAGE_LABEL).map((s) => [s, stageRole(s as audit.AuditStage)])
      ),
    },
    dispositionNotes: DISPOSITION_NOTE,
    stallMs: STALL_MS,
  })
}
