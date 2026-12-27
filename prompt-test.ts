#!/usr/bin/env node --experimental-strip-types

/**
 * Unit suite for the per-trade donation prompt.
 *
 * The assertion this file exists for is that **silence resolves to the pledge,
 * not to nothing**. `pledgedMinRatePct` is described in the rulebook as a
 * public pledge, and a promise that evaporates when its owner stops clicking is
 * not a promise. Several assertions below pin that from different angles,
 * including that there is no way to answer below the floor and no "give
 * nothing" outcome anywhere in the type.
 *
 * Usage: node --experimental-strip-types --import ./scripts/node-alias-hook.mjs prompt-test.ts
 */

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
import type { ConditionalPolicy } from "@/lib/donations/conditional-pledge"

let passed = 0
let failed = 0

function check(name: string, ok: boolean, detail = ""): void {
  if (ok) {
    passed++
    console.log(`  ✓ ${name}`)
  } else {
    failed++
    console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ""}`)
  }
}

const NOW = 1_767_000_000_000

const POLICY: ConditionalPolicy = {
  pledgedMinRatePct: 10,
  maxDailyDonationUsd: 100_000,
  donatedTodayUsd: 0,
}

function raise(over: Partial<Parameters<typeof raisePrompt>[0]> = {}): DonationPrompt {
  const { prompt } = raisePrompt({
    id: "ask_1",
    userId: "did:privy:tester",
    tradeId: "trade_1",
    charityId: "solar-future",
    profitUsd: 10_000,
    basis: "realized",
    policy: POLICY,
    correlationId: "corr_1",
    now: NOW,
    ...over,
  })
  if (!prompt) throw new Error("expected a prompt")
  return prompt
}

console.log("❓ Per-Trade Donation Prompt Suite\n")

// ── Raising ──────────────────────────────────────────────────────────
console.log("— when a question gets asked —")
{
  const p = raise()
  check("a profitable closed trade raises a prompt", p.state === "open")
  check("the profit is recorded", p.profitUsd === 10_000)
  check("choices are frozen at raise time", p.choices.length > 0)
  check("the pledged floor is captured", p.floorRatePct === 10)
  check("no rate is chosen yet", p.chosenRatePct === null && p.pledgeUsd === null)
  check("it has a deadline", p.expiresAt === NOW + PROMPT_TTL_MS)

  const loss = raisePrompt({
    id: "x", userId: "u", tradeId: "t", charityId: "c",
    profitUsd: -500, basis: "realized", policy: POLICY, correlationId: "k", now: NOW,
  })
  check("a losing trade raises nothing", loss.prompt === null)
  check(
    "and says a loss is never donated",
    loss.violations.some((v) => v.detail.toLowerCase().includes("never donated"))
  )

  const flat = raisePrompt({
    id: "x", userId: "u", tradeId: "t", charityId: "c",
    profitUsd: 0, basis: "realized", policy: POLICY, correlationId: "k", now: NOW,
  })
  check("a flat trade raises nothing", flat.prompt === null)

  const expected = raisePrompt({
    id: "x", userId: "u", tradeId: "t", charityId: "c",
    profitUsd: 10_000, basis: "expected", policy: POLICY, correlationId: "k", now: NOW,
  })
  check("expected profit cannot raise a prompt", expected.prompt === null)
  check(
    "and the refusal names why",
    expected.violations.some((v) => v.code === "prompt_requires_realized_profit")
  )

  // Frozen choices: the same input twice gives identical numbers.
  const a = raise()
  const b = raise()
  check(
    "raising twice with the same input gives identical choices",
    JSON.stringify(a.choices) === JSON.stringify(b.choices)
  )
}

// ── The load-bearing one ─────────────────────────────────────────────
console.log("\n— silence resolves to the pledge, not to nothing —")
{
  const p = raise()
  check("a fresh prompt is not expired", isExpired(p, NOW) === false)
  check("it is expired once the window closes", isExpired(p, NOW + PROMPT_TTL_MS) === true)

  const early = autoResolve(p, NOW + 1_000)
  check("it cannot be settled early", early.violations.some((v) => v.severity === "block"))
  check(
    "because the trader still has time",
    early.violations.some((v) => v.code === "prompt_still_open")
  )

  const lapsed = autoResolve(p, NOW + PROMPT_TTL_MS)
  check("once lapsed it settles", lapsed.prompt.state === "auto_resolved")
  check("at the pledged floor, not at zero", lapsed.prompt.chosenRatePct === 10)
  check("so the charity still gets something", lapsed.prompt.pledgeUsd === 1_000)
  check("and it is never zero", (lapsed.prompt.pledgeUsd ?? 0) > 0)
  check("the floor is recorded as the decider", lapsed.prompt.resolvedBy === "pledge_floor")
  check(
    "and the note explains that a lapsing pledge is not a pledge",
    lapsed.violations.some((v) => v.detail.toLowerCase().includes("not a pledge"))
  )
  check(
    "the resolved-by note says the window closed",
    RESOLVED_BY_NOTE.pledge_floor.toLowerCase().includes("window closed")
  )
}

// ── There is no way to give less than the pledge ──────────────────────
console.log("\n— you may give more than you pledged, never less —")
{
  const below = answerPrompt(raise(), 2, NOW + 100)
  check("answering below the floor is raised to it", below.prompt.chosenRatePct === 10)
  check("the pledge amount follows the floor", below.prompt.pledgeUsd === 1_000)
  check(
    "and the raise is reported",
    below.violations.some((v) => v.code === "raised_to_pledged_minimum")
  )
  check(
    "the reason states the direction of the rule",
    below.violations.some((v) => v.detail.toLowerCase().includes("never less"))
  )

  const zero = answerPrompt(raise(), 0, NOW + 100)
  check("answering zero still gives the pledge", zero.prompt.pledgeUsd === 1_000)
  check("there is no give-nothing outcome", (zero.prompt.pledgeUsd ?? 0) > 0)

  const negative = answerPrompt(raise(), -50, NOW + 100)
  check("a negative rate cannot drain anything", (negative.prompt.pledgeUsd ?? 0) === 1_000)

  const more = answerPrompt(raise(), 25, NOW + 100)
  check("answering above the floor is honoured", more.prompt.chosenRatePct === 25)
  check("and gives the charity more", more.prompt.pledgeUsd === 2_500)
  check("the trader keeps the rest", more.prompt.keptUsd === 7_500)
  check("the split is exact", (more.prompt.pledgeUsd ?? 0) + (more.prompt.keptUsd ?? 0) === 10_000)

  const over = answerPrompt(raise(), 500, NOW + 100)
  check("a rate above 100% clamps", over.prompt.chosenRatePct === 100)
  check("and gives the whole profit, never more", over.prompt.pledgeUsd === 10_000)
  check("leaving nothing kept, not a negative", over.prompt.keptUsd === 0)
}

// ── Answered once ────────────────────────────────────────────────────
console.log("\n— a question is answered once —")
{
  const answered = answerPrompt(raise(), 25, NOW + 100).prompt
  check("it is marked answered", answered.state === "answered")
  check("the trader is recorded as the decider", answered.resolvedBy === "trader")
  check("and when", answered.resolvedAt === NOW + 100)

  const again = answerPrompt(answered, 50, NOW + 200)
  check("answering twice is refused", again.violations.some((v) => v.severity === "block"))
  check("and the amount does not move", again.prompt.pledgeUsd === 2_500)

  const lapsedThenAnswered = autoResolve(raise(), NOW + PROMPT_TTL_MS).prompt
  const late = answerPrompt(lapsedThenAnswered, 50, NOW + PROMPT_TTL_MS + 100)
  check("a lapsed prompt cannot be answered after the fact", late.violations.some((v) => v.severity === "block"))
  check("and the floor pledge stands", late.prompt.pledgeUsd === 1_000)
  check(
    "the refusal says the pledge it created stands",
    late.violations.some((v) => v.detail.toLowerCase().includes("stands"))
  )

  const reResolve = autoResolve(lapsedThenAnswered, NOW + PROMPT_TTL_MS + 100)
  check("and it cannot be auto-resolved twice", reResolve.violations.some((v) => v.severity === "block"))
}

// ── Thresholds ───────────────────────────────────────────────────────
console.log("\n— a threshold lifts the answered rate —")
{
  const withTerms = raise({
    terms: { baseRatePct: 10, upliftRatePct: 40, thresholdUsd: 5_000 },
  })
  const cleared = answerPrompt(withTerms, 10, NOW + 100)
  check("clearing the bar applies the uplift", cleared.prompt.chosenRatePct === 40)
  check("so the charity gets more", cleared.prompt.pledgeUsd === 4_000)
  check("and the trader keeps less", cleared.prompt.keptUsd === 6_000)

  const under = raise({
    profitUsd: 1_000,
    terms: { baseRatePct: 10, upliftRatePct: 40, thresholdUsd: 5_000 },
  })
  const missed = answerPrompt(under, 10, NOW + 100)
  check("missing the bar keeps the answered rate", missed.prompt.chosenRatePct === 10)
  check("and the charity gets the base share", missed.prompt.pledgeUsd === 100)

  // The answered rate becomes the base, so a generous answer is not undone.
  const generous = answerPrompt(
    raise({ terms: { baseRatePct: 10, upliftRatePct: 40, thresholdUsd: 999_999 } }),
    50,
    NOW + 100
  )
  check(
    "a generous answer is not pulled down by an unmet threshold",
    generous.prompt.chosenRatePct === 50,
    String(generous.prompt.chosenRatePct)
  )
}

// ── Queues ───────────────────────────────────────────────────────────
console.log("\n— what still needs answering —")
{
  const open1 = raise({ id: "a", tradeId: "t_a", now: NOW })
  const open2 = raise({ id: "b", tradeId: "t_b", now: NOW + 5_000 })
  const done = answerPrompt(raise({ id: "c", tradeId: "t_c" }), 25, NOW + 100).prompt
  const all = [open2, done, open1]

  const pending = pendingPrompts(all)
  check("only open prompts are pending", pending.length === 2)
  check("closest to lapsing first", pending[0].id === "a", pending[0].id)
  check("an answered prompt is not pending", !pending.some((p) => p.id === "c"))

  check("nothing has lapsed yet", lapsedPrompts(all, NOW + 1_000).length === 0)
  check("both lapse once the window passes", lapsedPrompts(all, NOW + PROMPT_TTL_MS + 10_000).length === 2)
  check("an answered prompt never lapses",
    !lapsedPrompts(all, NOW + PROMPT_TTL_MS + 10_000).some((p) => p.id === "c"))
}

// ── No "declined" anywhere ───────────────────────────────────────────
console.log("\n— declining is answering at the floor —")
{
  const p = raise()
  const states = new Set<string>()
  states.add(p.state)
  states.add(answerPrompt(raise(), 25, NOW + 1).prompt.state)
  states.add(autoResolve(raise(), NOW + PROMPT_TTL_MS).prompt.state)
  check(
    "there are exactly three states and none is 'declined'",
    states.size === 3 && !states.has("declined"),
    [...states].join(",")
  )
  check(
    "and no resolver is an absence of a decision",
    !Object.keys(RESOLVED_BY_NOTE).some((k) => /none|declin|skip/i.test(k))
  )
}

console.log("\n" + "=".repeat(60))
console.log(`✅ Passed: ${passed}`)
console.log(`❌ Failed: ${failed}`)
console.log("=".repeat(60))
process.exit(failed > 0 ? 1 : 0)
