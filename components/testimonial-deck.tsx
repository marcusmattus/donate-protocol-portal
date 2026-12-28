"use client"

import { useCallback, useEffect, useMemo, useRef, useState } from "react"

/**
 * Fanned testimonial deck.
 *
 * Cards sit in a stack, the active one upright and the rest fanned behind it
 * by rotation and offset. `prev` and `next` move the deck.
 *
 * Two decisions shape the implementation:
 *
 * 1. **The deck is a loop, not a line.** Distance to the active card is a
 *    *wrapped* signed distance, so the card furthest clockwise is also one
 *    step anticlockwise. Without the wrap the fan would run out at both ends
 *    and the last card would have nowhere to go but back through the whole
 *    stack.
 * 2. **The portrait is drawn, not loaded.** `Portrait` renders initials on a
 *    disc and owns no layout decisions, so replacing its body with an `<img>`
 *    leaves the stacking, rotation and z-order untouched. The component has no
 *    asset dependency and nothing to 404.
 *
 * Under `prefers-reduced-motion` the fan is not slowed down, it is removed:
 * the deck renders as a plain list of every testimonial. A stack frozen
 * mid-rotation with five cards overlapping is unreadable; a list is not.
 */

type Testimonial = {
  id: string
  name: string
  title: string
  quote: string
}

/**
 * Placeholder copy. These are not real people and not real endorsements —
 * the component is meant to be lifted into a section and have this array
 * replaced.
 */
const TESTIMONIALS: Testimonial[] = [
  {
    id: "t1",
    name: "Avery Lin",
    title: "Product Lead",
    quote:
      "We replaced three internal dashboards with this and nobody asked for them back. The defaults were right often enough that we stopped overriding them.",
  },
  {
    id: "t2",
    name: "Jordan Okafor",
    title: "Engineering Manager",
    quote:
      "The part I did not expect was how little of it we had to configure. It arrived opinionated, and the opinions held up under our load.",
  },
  {
    id: "t3",
    name: "Sam Whitfield",
    title: "Head of Operations",
    quote:
      "Onboarding went from a week of hand-holding to an afternoon. That change alone paid for the migration twice over.",
  },
  {
    id: "t4",
    name: "Priya Raman",
    title: "Staff Designer",
    quote:
      "It respects the design system instead of fighting it. I have spent zero time undoing styles, which is not something I can say about the last four tools.",
  },
  {
    id: "t5",
    name: "Daniel Mercer",
    title: "Founder",
    quote:
      "We shipped the integration in a morning and it has not needed a second look since. Quiet software is underrated.",
  },
]

/** Restrained tints so the deck keeps one accent rather than a rainbow. */
const DISC_TINTS = ["#4F46E5", "#4338CA", "#52525B", "#3F3F46", "#6366F1"]

const EASE = "cubic-bezier(.16,1,.3,1)"
/** Cards further than this from the active one are not painted. */
const VISIBLE_DEPTH = 2

function initials(name: string) {
  return name
    .split(" ")
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? "")
    .join("")
}

/**
 * Signed distance from `i` to `active`, wrapped to the shorter way round.
 *
 * For 5 cards: active 0, i 4 → -1, not +4. This is what makes the deck a
 * loop; every other transform here is a function of this number.
 */
function wrappedDistance(i: number, active: number, n: number) {
  const half = Math.floor(n / 2)
  let d = i - active
  if (d > half) d -= n
  if (d < -half) d += n
  return d
}

/**
 * Owns no layout. Swap the inner element for an `<img>` and the deck's
 * stacking, rotation and z-order are unaffected.
 */
function Portrait({ name, tint }: { name: string; tint: string }) {
  return (
    <div
      aria-hidden="true"
      className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full"
      style={{ backgroundColor: tint }}
    >
      <span className="text-sm font-semibold tracking-wide text-white">
        {initials(name)}
      </span>
    </div>
  )
}

export function TestimonialDeck({
  items = TESTIMONIALS,
}: {
  items?: Testimonial[]
}) {
  const n = items.length
  const [active, setActive] = useState(0)
  const [reduced, setReduced] = useState(false)
  const [narrow, setNarrow] = useState(false)
  const liveRef = useRef<HTMLParagraphElement>(null)

  useEffect(() => {
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)")
    const small = window.matchMedia("(max-width: 640px)")
    const sync = () => {
      setReduced(motion.matches)
      setNarrow(small.matches)
    }
    sync()
    motion.addEventListener("change", sync)
    small.addEventListener("change", sync)
    return () => {
      motion.removeEventListener("change", sync)
      small.removeEventListener("change", sync)
    }
  }, [])

  const go = useCallback(
    (step: number) => setActive((a) => (a + step + n) % n),
    [n],
  )

  // Narrow viewports get a tighter fan so the deck never reaches past the
  // viewport edge — the spread shrinks, the card does not.
  // The narrow numbers are not a guess. At 390px the widest card edge is
  // (viewport/2) + (depth x offset) + (half card width projected through its
  // rotation); with x:12 and rotate:3 that lands at ~385px, inside the
  // viewport. A larger fan overflowed by 5px even though the card itself fit.
  const spread = useMemo(
    () => (narrow ? { x: 12, rotate: 3, lift: 8 } : { x: 44, rotate: 7, lift: 12 }),
    [narrow],
  )

  // ── Reduced motion: a list, not a slowed-down fan ──
  if (reduced) {
    return (
      <div className="w-full max-w-2xl">
        <ol className="flex flex-col gap-4">
          {items.map((t, i) => (
            <li
              key={t.id}
              className="rounded-2xl border border-[#E4E4E7] bg-white p-6"
              style={{ boxShadow: "0 1px 2px rgba(9,9,11,.04)" }}
            >
              <div className="flex items-center gap-3">
                <Portrait name={t.name} tint={DISC_TINTS[i % DISC_TINTS.length]} />
                <div className="min-w-0">
                  <p className="truncate text-sm font-semibold text-[#09090B]">
                    {t.name}
                  </p>
                  <p className="truncate text-sm text-[#71717A]">{t.title}</p>
                </div>
              </div>
              <p className="mt-4 text-[0.9375rem] leading-relaxed text-[#09090B]">
                {t.quote}
              </p>
            </li>
          ))}
        </ol>
      </div>
    )
  }

  return (
    <div className="flex w-full max-w-2xl flex-col items-center">
      <div
        className="relative w-full"
        style={{ height: narrow ? 340 : 300 }}
        onKeyDown={(e) => {
          if (e.key === "ArrowLeft") {
            e.preventDefault()
            go(-1)
          }
          if (e.key === "ArrowRight") {
            e.preventDefault()
            go(1)
          }
        }}
        tabIndex={0}
        role="group"
        aria-roledescription="carousel"
        aria-label="Testimonials"
      >
        {items.map((t, i) => {
          const d = wrappedDistance(i, active, n)
          const depth = Math.abs(d)
          const hidden = depth > VISIBLE_DEPTH
          const isActive = d === 0
          return (
            <article
              key={t.id}
              aria-hidden={!isActive}
              className="absolute left-1/2 top-0 w-[min(22rem,calc(100vw-5rem))] rounded-2xl border border-[#E4E4E7] bg-white p-6"
              style={{
                // translate(-50%) centres the card; the fan is layered after
                // it. Written in one transform so nothing composes twice.
                transform: `translateX(calc(-50% + ${d * spread.x}px)) translateY(${depth * spread.lift}px) rotate(${d * spread.rotate}deg) scale(${1 - depth * 0.05})`,
                zIndex: n - depth,
                opacity: hidden ? 0 : 1,
                pointerEvents: isActive ? "auto" : "none",
                boxShadow: "0 1px 2px rgba(9,9,11,.04)",
                transition: `transform 520ms ${EASE}, opacity 320ms ${EASE}`,
              }}
            >
              <div className="flex items-center gap-3">
                <Portrait name={t.name} tint={DISC_TINTS[i % DISC_TINTS.length]} />
                <div className="min-w-0">
                  <p className="truncate text-sm font-semibold text-[#09090B]">
                    {t.name}
                  </p>
                  <p className="truncate text-sm text-[#71717A]">{t.title}</p>
                </div>
              </div>
              <p className="mt-4 text-[0.9375rem] leading-relaxed text-[#09090B]">
                {t.quote}
              </p>
            </article>
          )
        })}
      </div>

      {/* The visible cards are aria-hidden except the active one, so the quote
          is announced here on change rather than read as a stack of five. */}
      <p ref={liveRef} aria-live="polite" className="sr-only">
        {items[active].name}, {items[active].title}. {items[active].quote}
      </p>

      <div className="mt-8 flex items-center gap-3">
        <button
          type="button"
          onClick={() => go(-1)}
          aria-label="Previous testimonial"
          className="flex h-10 w-10 items-center justify-center rounded-xl border border-[#E4E4E7] bg-white text-[#09090B] transition-colors hover:bg-[#FAFAFA] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#4F46E5]"
          style={{ boxShadow: "0 1px 2px rgba(9,9,11,.04)" }}
        >
          <span aria-hidden="true">←</span>
        </button>

        <p className="min-w-[4rem] text-center text-sm tabular-nums text-[#71717A]">
          {active + 1} / {n}
        </p>

        <button
          type="button"
          onClick={() => go(1)}
          aria-label="Next testimonial"
          className="flex h-10 w-10 items-center justify-center rounded-xl border border-[#E4E4E7] bg-white text-[#09090B] transition-colors hover:bg-[#FAFAFA] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#4F46E5]"
          style={{ boxShadow: "0 1px 2px rgba(9,9,11,.04)" }}
        >
          <span aria-hidden="true">→</span>
        </button>
      </div>
    </div>
  )
}
