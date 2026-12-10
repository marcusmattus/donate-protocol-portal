/**
 * Per-user policy storage.
 *
 * In-process, like `lib/tradingview/connection-store.ts` and
 * `lib/privy/accounts.ts`, and for the same reason: the exchange credential
 * store earned a database because losing a sealed secret is unrecoverable,
 * whereas losing a policy means a user falls back to `DEFAULT_POLICY` — which
 * is the *safest* configuration in the file, not the most dangerous one. A
 * restart therefore re-tightens rather than loosens.
 *
 * That asymmetry is the whole argument, and it is worth being explicit that it
 * is an argument about this particular default. If `DEFAULT_POLICY` ever shipped
 * with `liveTradingEnabled: true`, losing a user's stricter policy would
 * silently widen what they permitted and this module would need a table the
 * same day.
 *
 * `storageNote()` exists so a surface can say "settings reset on restart"
 * instead of implying durability the process cannot provide.
 */

import {
  DEFAULT_POLICY,
  type PolicyCorrection,
  type TradingDonationPolicy,
  normalizePolicy,
} from "@/lib/rules/trading-donation"

const POLICIES = new Map<string, TradingDonationPolicy>()

/** The user's policy, or the defaults when they have never set one. */
export function getPolicy(userId: string): TradingDonationPolicy {
  return POLICIES.get(userId) ?? DEFAULT_POLICY
}

/**
 * Apply a partial update.
 *
 * The update is merged onto the user's *current* policy, not onto the defaults,
 * so a form that submits one field does not reset the other nine. Normalization
 * runs on the merged result and its corrections are returned for the caller to
 * show.
 */
export function updatePolicy(
  userId: string,
  patch: Partial<TradingDonationPolicy> | null | undefined
): { policy: TradingDonationPolicy; corrections: PolicyCorrection[] } {
  const { policy, corrections } = normalizePolicy(patch, getPolicy(userId))
  POLICIES.set(userId, policy)
  return { policy, corrections }
}

export function resetPolicy(userId: string): TradingDonationPolicy {
  POLICIES.delete(userId)
  return DEFAULT_POLICY
}

export function storageNote(): string {
  return "Policy is held in process memory and returns to the defaults on restart. The defaults are the strictest setting, so a restart tightens rather than loosens."
}

/** Test seam. */
export function resetAllPolicies(): void {
  POLICIES.clear()
}
