/**
 * The per-trade donation prompt — "this one made money; how much goes over?"
 *
 * ## What this adds that the split maths did not
 *
 * `conditional-pledge.ts` can already compute the choices. What it cannot do is
 * *hold a question open*. A prompt is a decision the agent raised and the
 * trader has not yet made: it exists, it is attached to one closed trade, it
 * can be answered once, and — the part that matters — it resolves on its own if
 * nobody answers.
 *
 * ## Silence resolves to the pledge, not to nothing
 *
 * This is the design decision the whole module turns on, and it follows from
 * the rulebook rather than from taste. `pledgedMinRatePct` is described as "a
 * public pledge: `donationRatePct` can never be set below this". A promise that
 * evaporates when its owner stops clicking is not a promise. So an unanswered
 * prompt does not expire into a zero donation — it resolves at the pledged
 * floor, and `resolvedBy` records that the floor rather than the trader decided
 * it.
 *
 * The same reasoning removes "decline" as a state. A trader may always give
 * *more* than they pledged and never less, so declining a prompt is answering
 * it at the floor. Modelling a separate `declined` state would be modelling an
 * outcome the pledge forbids, and would invite a UI that offers it.
 *
 * ## One prompt per trade
 *
 * A trade closes once, so it gets one prompt. The store enforces that by trade
 * id rather than this module, but `raisePrompt` is pure and idempotent given
 * the same input, so a caller that raises twice gets two identical prompts
 * rather than a corrupted one — and the store refuses the second.
 *
 * Pure: no I/O, no clock beyond an injected `now`. Choices are computed once at
 * raise time and frozen into the prompt, so the numbers a trader is looking at
 * do not shift under them between render and answer.
 */

import {
  proposeSplits,
  resolveConditional,
  type ConditionalPolicy,
  type ConditionalTerms,
  type ProfitBasis,
  type SplitChoice,
} from "@/lib/donations/conditional-pledge"
import type { PledgeViolation } from "@/lib/donations/pledge-pool"

/** How long a prompt waits for an answer before the pledge floor settles it. */
export const PROMPT_TTL_MS = 24 * 60 * 60 * 1000

export type PromptState = "open" | "answered" | "auto_resolved"

/** Who decided the rate. Never the absence of a decision. */
export type ResolvedBy = "trader" | "pledge_floor"

export interface DonationPrompt {
  id: string
  userId: string
  /** The closed trade this question is about. One prompt per trade. */
  tradeId: string
  charityId: string
  /** Realized profit. Expected profit cannot raise a prompt. */
  profitUsd: number
  /**
   * The rates offered, frozen at raise time.
   *
   * Frozen rather than recomputed on read, so the figures a trader is looking
   * at cannot move between the render and the click.
   */
  choices: SplitChoice[]
  /** The public pledge. The rate that applies if nobody answers. */
  floorRatePct: number
  /** Optional threshold terms, when the trader set a bar for this trade. */
  terms: ConditionalTerms | null
  state: PromptState
  chosenRatePct: number | null
  pledgeUsd: number | null
  keptUsd: number | null
  resolvedBy: ResolvedBy | null
  raisedAt: number
  resolvedAt: number | null
  expiresAt: number
  correlationId: string
}

export interface RaisePromptInput {
  id: string
  userId: string
  tradeId: string
  charityId: string
  profitUsd: number
  /** Required: only realized profit may raise a prompt. */
  basis: ProfitBasis
  policy: ConditionalPolicy
  terms?: ConditionalTerms | null
  correlationId: string
  now: number
  ttlMs?: number
}

export interface RaisePromptResult {
  prompt: DonationPrompt | null
  violations: PledgeViolation[]
}

/**
 * Raise the question for one closed trade.
 *
 * Returns `prompt: null` with the reason rather than throwing, so a caller can
 * render the refusal. A losing or flat trade raises nothing at all: asking a
 * trader what share of a loss to give away is not a question.
 */
export function raisePrompt(input: RaisePromptInput): RaisePromptResult {
  const violations: PledgeViolation[] = []

  if (input.basis !== "realized") {
    violations.push({
      code: "prompt_requires_realized_profit",
      detail:
        "A prompt is raised on a closed trade's realized profit. Expected profit can preview the choices but cannot raise the question.",
      origin: "invariant",
      severity: "block",
    })
  }
  if (!(input.profitUsd > 0)) {
    violations.push({
      code: "no_profit_to_ask_about",
      detail:
        input.profitUsd < 0
          ? "This trade lost money. There is nothing to split, and a loss is never donated."
          : "This trade is flat. There is nothing to split.",
      origin: "invariant",
      severity: "block",
    })
  }

  if (violations.some((v) => v.severity === "block")) {
    return { prompt: null, violations }
  }

  const proposal = proposeSplits(input.profitUsd, input.policy, "realized")
  const floorRatePct = clampRate(input.policy.pledgedMinRatePct)
  const ttl = input.ttlMs ?? PROMPT_TTL_MS

  return {
    prompt: {
      id: input.id,
      userId: input.userId,
      tradeId: input.tradeId,
      charityId: input.charityId,
      profitUsd: round2(input.profitUsd),
      choices: proposal.choices,
      floorRatePct,
      terms: input.terms ?? null,
      state: "open",
      chosenRatePct: null,
      pledgeUsd: null,
      keptUsd: null,
      resolvedBy: null,
      raisedAt: input.now,
      resolvedAt: null,
      expiresAt: input.now + ttl,
      correlationId: input.correlationId,
    },
    violations,
  }
}

export interface AnswerResult {
  prompt: DonationPrompt
  violations: PledgeViolation[]
}

/**
 * Answer a prompt with a rate.
 *
 * A rate below the pledged floor is raised to it with a note rather than
 * refused. The trader asked for less than they promised, and the promise wins —
 * but refusing the click outright would leave the prompt open and teach nothing
 * about why. There is deliberately no way to answer below the floor, and
 * therefore no "give nothing" answer.
 */
export function answerPrompt(prompt: DonationPrompt, ratePct: number, now: number): AnswerResult {
  const violations: PledgeViolation[] = []

  if (prompt.state !== "open") {
    return {
      prompt,
      violations: [
        {
          code: "prompt_already_resolved",
          detail:
            prompt.state === "answered"
              ? "This prompt has already been answered."
              : "This prompt expired and was settled at your pledged minimum. The pledge it created stands.",
          origin: "invariant",
          severity: "block",
        },
      ],
    }
  }

  let applied = clampRate(ratePct)
  if (applied < prompt.floorRatePct) {
    violations.push({
      code: "raised_to_pledged_minimum",
      detail: `Your public pledge is ${prompt.floorRatePct}%, so ${applied}% was raised to it. You can always give more than you pledged, never less.`,
      origin: "policy",
      severity: "note",
    })
    applied = prompt.floorRatePct
  }

  return { prompt: settle(prompt, applied, "trader", now), violations }
}

/**
 * Settle an expired prompt at the pledged floor.
 *
 * Refuses a prompt that has not expired: resolving early would take the
 * decision away from a trader who still has time to make it.
 */
export function autoResolve(prompt: DonationPrompt, now: number): AnswerResult {
  if (prompt.state !== "open") {
    return {
      prompt,
      violations: [
        {
          code: "prompt_already_resolved",
          detail: "This prompt is already settled.",
          origin: "invariant",
          severity: "block",
        },
      ],
    }
  }
  if (!isExpired(prompt, now)) {
    return {
      prompt,
      violations: [
        {
          code: "prompt_still_open",
          detail: "This prompt has not expired. The trader still has time to answer it.",
          origin: "invariant",
          severity: "block",
        },
      ],
    }
  }

  return {
    prompt: settle(prompt, prompt.floorRatePct, "pledge_floor", now),
    violations: [
      {
        code: "settled_at_pledged_minimum",
        detail: `Nobody answered within the window, so your public pledge of ${prompt.floorRatePct}% applied. A pledge that lapses when you stop clicking is not a pledge.`,
        origin: "policy",
        severity: "note",
      },
    ],
  }
}

/** Compute the amounts and close the prompt. Pure: returns a new prompt. */
function settle(
  prompt: DonationPrompt,
  ratePct: number,
  by: ResolvedBy,
  now: number
): DonationPrompt {
  // When the trader set a threshold for this trade, the terms decide whether
  // the uplift applies; the answered rate becomes the base.
  let effectiveRate = ratePct
  if (prompt.terms) {
    const resolution = resolveConditional(
      { ...prompt.terms, baseRatePct: ratePct },
      prompt.profitUsd,
      { pledgedMinRatePct: prompt.floorRatePct, maxDailyDonationUsd: Infinity, donatedTodayUsd: 0 },
      "realized"
    )
    effectiveRate = resolution.appliedRatePct
  }

  const pledgeUsd = round2((prompt.profitUsd * effectiveRate) / 100)
  return {
    ...prompt,
    state: by === "trader" ? "answered" : "auto_resolved",
    chosenRatePct: effectiveRate,
    pledgeUsd,
    keptUsd: round2(Math.max(prompt.profitUsd - pledgeUsd, 0)),
    resolvedBy: by,
    resolvedAt: now,
  }
}

export function isExpired(prompt: DonationPrompt, now: number): boolean {
  return now >= prompt.expiresAt
}

/** Open prompts, oldest first — the one closest to lapsing is the one to answer. */
export function pendingPrompts(prompts: readonly DonationPrompt[]): DonationPrompt[] {
  return prompts.filter((p) => p.state === "open").sort((a, b) => a.expiresAt - b.expiresAt)
}

/** Prompts that have run out of time and still need settling at the floor. */
export function lapsedPrompts(prompts: readonly DonationPrompt[], now: number): DonationPrompt[] {
  return prompts.filter((p) => p.state === "open" && isExpired(p, now))
}

/** Plain-language note for how a prompt ended, so no surface invents wording. */
export const RESOLVED_BY_NOTE: Record<ResolvedBy, string> = {
  trader: "You chose this share.",
  pledge_floor: "Settled at your public pledge because the window closed without an answer.",
}

function clampRate(v: number): number {
  if (!Number.isFinite(v)) return 0
  return Math.min(Math.max(Math.round(v), 0), 100)
}

function round2(v: number): number {
  return Math.round(v * 100) / 100
}
