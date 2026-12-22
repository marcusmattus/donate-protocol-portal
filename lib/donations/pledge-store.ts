/**
 * Where pledges live.
 *
 * In memory, like the policy store, the audit ledger and the donation ledger on
 * this branch. The trade-off here is worse than the policy store's, and worth
 * being plain about rather than filing under "same as the others".
 *
 * Losing a policy on restart is safe: it falls back to `DEFAULT_POLICY`, which
 * is the strictest configuration in the file, so a restart tightens. Losing a
 * *pledge* is not safe in that way. A pledged or locked bag is money a charity
 * has a claim on, and a restart erases the claim without erasing the fact that
 * profit was skimmed for it. Nothing is stolen — the money never moved — but
 * the record that it was promised is gone, and the donor is the only one left
 * who knows.
 *
 * So this is the module that most needs a database before anything settles for
 * real. It is in memory because nothing on this branch settles for real:
 * `LIVE_EXECUTION_WIRED` is false and every receipt is simulated. The day that
 * changes, this store has to change first, and `storageNote()` says so to any
 * surface that asks.
 */

import type { Pledge } from "@/lib/donations/pledge-pool"

const PLEDGES: Pledge[] = []

/** Monotonic within a process; the id is not meaningful across restarts. */
let seq = 0

export function nextPledgeId(userId: string, now: number): string {
  seq += 1
  const who = userId.slice(-6).replace(/[^a-zA-Z0-9]/g, "") || "anon"
  return `plg_${now.toString(36)}_${who}_${seq.toString(36)}`
}

export function savePledge(pledge: Pledge): Pledge {
  const at = PLEDGES.findIndex((p) => p.id === pledge.id)
  if (at === -1) PLEDGES.push(pledge)
  else PLEDGES[at] = pledge
  return pledge
}

export function getPledge(id: string): Pledge | undefined {
  return PLEDGES.find((p) => p.id === id)
}

/**
 * One user's pledges, newest first.
 *
 * Scoped by user on the way out rather than trusted from the caller, so a
 * surface cannot accidentally render another donor's bag by passing the wrong
 * filter.
 */
export function listPledges(userId: string): Pledge[] {
  return PLEDGES.filter((p) => p.userId === userId).sort((a, b) => b.createdAt - a.createdAt)
}

/** A user's pledges for one charity, for the per-charity bag view. */
export function listPledgesForCharity(userId: string, charityId: string): Pledge[] {
  return listPledges(userId).filter((p) => p.charityId === charityId)
}

export function storageNote(): string {
  return "Pledges are held in memory and do not survive a restart. A pledged or locked bag is a claim a charity holds, so this store needs a database before anything settles for real."
}

/** Test seam. Not reachable from any route. */
export function resetPledges(): void {
  PLEDGES.length = 0
  seq = 0
}
