/**
 * Where donation prompts live.
 *
 * In memory, like the pledge store beside it. The trade-off here differs from
 * both of its neighbours and is worth naming rather than filing under "same as
 * the others".
 *
 * Losing a policy on restart falls back to the strictest default, so a restart
 * tightens. Losing a *pledge* erases a claim a charity held. Losing an open
 * *prompt* is different again: the question disappears, so the pledged floor
 * never gets applied to that trade and the charity silently receives nothing
 * for it. The promise is not broken by a decision — it is broken by the
 * question going missing, which is harder to notice.
 *
 * That makes `lapsedPrompts` the thing a real deployment has to run on a
 * schedule against a durable store, not an in-process list. Nothing here does
 * that yet, and `storageNote()` says so.
 */

import type { DonationPrompt } from "@/lib/donations/prompt"

const PROMPTS: DonationPrompt[] = []

let seq = 0

export function nextPromptId(tradeId: string, now: number): string {
  seq += 1
  const t = tradeId.slice(-8).replace(/[^a-zA-Z0-9]/g, "") || "trade"
  return `ask_${now.toString(36)}_${t}_${seq.toString(36)}`
}

export function savePrompt(prompt: DonationPrompt): DonationPrompt {
  const at = PROMPTS.findIndex((p) => p.id === prompt.id)
  if (at === -1) PROMPTS.push(prompt)
  else PROMPTS[at] = prompt
  return prompt
}

export function getPrompt(id: string): DonationPrompt | undefined {
  return PROMPTS.find((p) => p.id === id)
}

/**
 * Any prompt already raised for this trade, whatever its state.
 *
 * Checked against every state rather than only `open`, because a trade whose
 * prompt was already answered must not be able to raise a second one — that
 * would let a caller ask twice and pledge twice from one profit.
 */
export function findForTrade(userId: string, tradeId: string): DonationPrompt | undefined {
  return PROMPTS.find((p) => p.userId === userId && p.tradeId === tradeId)
}

/** One user's prompts, newest first. Scoped on the way out, not by the caller. */
export function listPrompts(userId: string): DonationPrompt[] {
  return PROMPTS.filter((p) => p.userId === userId).sort((a, b) => b.raisedAt - a.raisedAt)
}

export function storageNote(): string {
  return "Prompts are held in memory and do not survive a restart. An open prompt that disappears takes the pledged floor with it, so a real deployment needs a durable store and a scheduled sweep of lapsed prompts."
}

/** Test seam. Not reachable from any route. */
export function resetPrompts(): void {
  PROMPTS.length = 0
  seq = 0
}
