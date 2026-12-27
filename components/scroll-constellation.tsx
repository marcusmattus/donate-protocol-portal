"use client"

import { useEffect, useRef, useState } from "react"

/**
 * Scroll-driven constellation.
 *
 * A center hexagon grows as the track scrolls past, then draws a line out to
 * each satellite in turn. The satellites are the real stages a signal passes
 * through in this codebase, so the diagram doubles as the pipeline it
 * describes rather than being decoration.
 *
 * Three constraints shaped the implementation:
 *
 * 1. No animation library. The project has none, and adding one to draw six
 *    lines would be a build-time dependency for something CSS transforms do.
 * 2. Only `transform` and `opacity` animate, so every frame stays on the
 *    compositor. Scroll reads are throttled through requestAnimationFrame and
 *    the listener is passive.
 * 3. `prefers-reduced-motion` gets the finished diagram immediately, with no
 *    scroll listener attached at all — not a faster version of the animation.
 *
 * The visual is `aria-hidden`; the same information is a plain ordered list
 * for screen readers, because the stage order is the point.
 */

type Node = {
  id: string
  label: string
  detail: string
  /** Degrees clockwise from twelve o'clock. */
  angle: number
}

/** Satellites in pipeline order, evenly spaced from the top. */
const NODES: Node[] = [
  { id: "signals", label: "Signals", detail: "TradingView + exchange feeds", angle: 0 },
  { id: "risk", label: "Risk", detail: "Invariants, then your policy", angle: 60 },
  { id: "intent", label: "Execution", detail: "Intent only, never a direct order", angle: 120 },
  { id: "pledge", label: "Pledge", detail: "Yield and realised profit", angle: 180 },
  { id: "terminal", label: "Terminal", detail: "Every hop, hash-chained", angle: 240 },
  { id: "charity", label: "Charity", detail: "Settled, not promised", angle: 300 },
]

/** Satellite ring radius, in viewBox units from a 100x100 centre. */
const RADIUS = 34

/** Fraction of the track spent growing the core before any line is drawn. */
const GROW_PHASE = 0.34

/** Fraction of the track each line takes to draw. */
const LINE_SPAN = 0.17

const clamp01 = (n: number) => (n < 0 ? 0 : n > 1 ? 1 : n)

function nodePosition(angle: number, radius: number = RADIUS) {
  // -90 so angle 0 sits at twelve o'clock rather than three.
  const rad = ((angle - 90) * Math.PI) / 180
  return { x: 50 + radius * Math.cos(rad), y: 50 + radius * Math.sin(rad) }
}

/**
 * Satellites in the top half carry their label above the hexagon, the rest
 * below, so the text always sits on the outer side of the ring. With every
 * label below, the spokes running outward from the core cut straight through
 * the text of the upper nodes.
 */
function labelsAbove(angle: number) {
  return angle < 90 || angle > 270
}

/**
 * How far node `i`'s line has drawn at overall progress `p`.
 *
 * Each node gets its own window after the grow phase, so the lines reach out
 * one at a time instead of all at once.
 */
function lineProgress(p: number, i: number, count: number) {
  const usable = 1 - GROW_PHASE
  // Stagger so the last line still finishes inside the track.
  const step = count > 1 ? (usable - LINE_SPAN) / (count - 1) : 0
  const start = GROW_PHASE + step * i
  return clamp01((p - start) / LINE_SPAN)
}

export function ScrollConstellation() {
  const trackRef = useRef<HTMLDivElement>(null)
  const frameRef = useRef<number | null>(null)
  const [progress, setProgress] = useState(0)
  const [reduced, setReduced] = useState(false)

  useEffect(() => {
    const query = window.matchMedia("(prefers-reduced-motion: reduce)")
    const apply = () => setReduced(query.matches)
    apply()
    query.addEventListener("change", apply)
    return () => query.removeEventListener("change", apply)
  }, [])

  useEffect(() => {
    // Reduced motion gets the finished state and no listener, so there is
    // nothing to throttle and nothing to clean up.
    if (reduced) {
      setProgress(1)
      return
    }

    const read = () => {
      frameRef.current = null
      const track = trackRef.current
      if (!track) return
      const rect = track.getBoundingClientRect()
      const travel = rect.height - window.innerHeight
      if (travel <= 0) {
        setProgress(1)
        return
      }
      setProgress(clamp01(-rect.top / travel))
    }

    const onScroll = () => {
      // Coalesce bursts of scroll events into one read per frame.
      if (frameRef.current === null) frameRef.current = requestAnimationFrame(read)
    }

    read()
    window.addEventListener("scroll", onScroll, { passive: true })
    window.addEventListener("resize", onScroll, { passive: true })
    return () => {
      window.removeEventListener("scroll", onScroll)
      window.removeEventListener("resize", onScroll)
      if (frameRef.current !== null) cancelAnimationFrame(frameRef.current)
    }
  }, [reduced])

  const grow = clamp01(progress / GROW_PHASE)
  const coreScale = 0.42 + grow * 0.58
  const connected = NODES.filter((_, i) => lineProgress(progress, i, NODES.length) > 0.98).length

  return (
    <section
      ref={trackRef}
      aria-labelledby="constellation-heading"
      className="relative h-[320vh]"
      data-testid="scroll-constellation"
    >
      <div className="sticky top-0 flex h-screen flex-col items-center justify-center overflow-hidden px-6">
        <h2
          id="constellation-heading"
          className="text-center text-xs uppercase tracking-[0.4em] text-teal-400/70"
          style={{ fontFamily: "var(--font-jetbrains), monospace" }}
        >
          One signal, six checkpoints
        </h2>
        <p className="mt-4 max-w-md text-center text-sm text-slate-400">
          Scroll to follow a single trade from feed to donation. Nothing skips a
          checkpoint, including the ones that can refuse it.
        </p>

        {/* Screen readers get the stage order as text; the diagram conveys the
            same thing visually and is hidden from the tree. */}
        <ol className="sr-only">
          {NODES.map((n) => (
            <li key={n.id}>
              {n.label}: {n.detail}
            </li>
          ))}
        </ol>

        <div
          aria-hidden="true"
          className="relative mt-8 aspect-square w-full max-w-[34rem]"
        >
          <svg
            viewBox="0 0 100 100"
            className="absolute inset-0 h-full w-full overflow-visible"
          >
            <defs>
              <radialGradient id="dp-core-glow">
                <stop offset="0%" stopColor="#14b8a6" stopOpacity="0.45" />
                <stop offset="70%" stopColor="#14b8a6" stopOpacity="0.06" />
                <stop offset="100%" stopColor="#14b8a6" stopOpacity="0" />
              </radialGradient>
            </defs>

            <circle
              cx="50"
              cy="50"
              r={26 * coreScale}
              fill="url(#dp-core-glow)"
              style={{ opacity: grow }}
            />

            {NODES.map((node, i) => {
              // Stop ~4 units short: the satellite hexagon is about that
              // radius, so the stroke meets its edge rather than crossing it.
              const { x, y } = nodePosition(node.angle, RADIUS - 4)
              const drawn = lineProgress(progress, i, NODES.length)
              return (
                <line
                  key={node.id}
                  x1="50"
                  y1="50"
                  x2={x}
                  y2={y}
                  stroke={drawn > 0.98 ? "#2dd4bf" : "#14b8a6"}
                  strokeWidth="0.4"
                  strokeLinecap="round"
                  // pathLength normalises the dash maths to 0..1 regardless of
                  // the line's real length, so every spoke draws in step.
                  pathLength={1}
                  strokeDasharray={1}
                  strokeDashoffset={1 - drawn}
                  style={{ opacity: drawn > 0 ? 0.3 + drawn * 0.7 : 0 }}
                />
              )
            })}
          </svg>

          {/* Core */}
          <div
            // No -translate-x-1/2 here: Tailwind v4 emits those as the
            // standalone `translate` property, which composes with `transform`
            // rather than being overridden by it, so the shift would apply
            // twice and park the core half its width off-centre.
            className="absolute left-1/2 top-1/2 h-[22%] w-[22%]"
            style={{
              transform: `translate(-50%, -50%) scale(${coreScale})`,
              transition: reduced ? "none" : "transform 90ms linear",
            }}
          >
            <div className="dp-hex flex h-full w-full items-center justify-center bg-gradient-to-br from-teal-300 to-teal-600">
              <span
                className="text-[0.55rem] font-bold uppercase tracking-tight text-slate-950"
                style={{ fontFamily: "var(--font-jetbrains), monospace" }}
              >
                Core
              </span>
            </div>
          </div>

          {/* Satellites */}
          {NODES.map((node, i) => {
            const { x, y } = nodePosition(node.angle)
            const drawn = lineProgress(progress, i, NODES.length)
            const live = drawn > 0.98
            return (
              <div
                key={node.id}
                className={`absolute flex w-28 items-center ${
                  labelsAbove(node.angle) ? "flex-col-reverse" : "flex-col"
                }`}
                style={{
                  left: `${x}%`,
                  top: `${y}%`,
                  opacity: 0.25 + drawn * 0.75,
                  transform: `translate(-50%, -50%) scale(${0.8 + drawn * 0.2})`,
                  transition: reduced ? "none" : "opacity 120ms linear, transform 120ms linear",
                }}
              >
                <div
                  className={`dp-hex h-8 w-8 ${
                    live ? "bg-teal-400" : "bg-slate-700"
                  }`}
                />
                <div
                  className={`flex flex-col items-center ${
                    labelsAbove(node.angle) ? "mb-2" : "mt-2"
                  }`}
                >
                  <span
                    className={`text-[0.6rem] font-semibold uppercase tracking-widest ${
                      live ? "text-teal-300" : "text-slate-500"
                    }`}
                    style={{ fontFamily: "var(--font-jetbrains), monospace" }}
                  >
                    {node.label}
                  </span>
                  <span className="mt-1 text-center text-[0.6rem] leading-tight text-slate-500">
                    {node.detail}
                  </span>
                </div>
              </div>
            )
          })}
        </div>

        <p
          className="mt-6 text-[0.65rem] uppercase tracking-[0.3em] text-slate-600"
          style={{ fontFamily: "var(--font-jetbrains), monospace" }}
        >
          {connected} / {NODES.length} connected
        </p>
      </div>
    </section>
  )
}
