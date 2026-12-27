import Link from "next/link"
import { NavDark } from "@/components/nav-dark"
import { ScrollConstellation } from "@/components/scroll-constellation"
import { TerminalPlugGuide } from "@/components/terminal-plug-guide"

const mono = { fontFamily: "var(--font-jetbrains), monospace" } as const

/**
 * Landing page.
 *
 * Rebuilt around one idea per screen. The previous version stacked a hero, an
 * impact ticker, a strategy leaderboard, a charity marketplace, a how-it-works
 * grid and a CTA into a single scroll, most of it populated with invented
 * figures — made-up win rates, follower counts and dollars raised presented as
 * if they were real protocol activity. None of that is carried over: the
 * numbers stated here are ones the codebase can back (eight invariants, 22 MCP
 * tools, 20 of them read-only), and the rest of the page explains the pipeline
 * rather than advertising returns.
 */

const PILLARS = [
  {
    title: "Invariants, not promises",
    body: "Eight rules sit outside your settings and are checked even when policy would allow the trade. Principal is never donatable. A pledge at risk is never counted as donated.",
  },
  {
    title: "A signal is an input",
    body: "A TradingView alert is market data, never authorisation. It passes the risk engine and becomes an execution intent, which is recorded whether or not it is allowed to proceed.",
  },
  {
    title: "Replayable, not reported",
    body: "Every hop writes to an append-only ledger chained by hash. The terminal replays a decision from the ledger rather than from a summary written afterwards.",
  },
]

export default function Home() {
  return (
    <div className="flex min-h-screen flex-col bg-[#020617] text-slate-50">
      <NavDark />

      <main className="flex-grow">
        {/* ─── Hero ─── */}
        <section className="relative overflow-hidden px-6 pt-24 pb-28">
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 terminal-grid opacity-60"
          />
          <div
            aria-hidden="true"
            className="pointer-events-none absolute left-1/2 top-0 h-[32rem] w-[32rem] -translate-x-1/2 -translate-y-1/3 rounded-full bg-teal-500/10 blur-3xl"
          />

          <div className="relative mx-auto max-w-3xl text-center">
            <p
              className="text-xs uppercase tracking-[0.4em] text-teal-400/80"
              style={mono}
            >
              Trade smarter · Give automatically
            </p>

            <h1 className="mt-6 text-4xl font-semibold leading-[1.1] tracking-tight text-white sm:text-6xl">
              A risk layer between your terminal
              <br className="hidden sm:block" /> and your giving
            </h1>

            <p className="mx-auto mt-6 max-w-xl text-lg leading-relaxed text-slate-400">
              Connect the terminal you already trade on. Donate Protocol decides
              what may be donated, refuses what breaks a rule, and keeps a
              replayable record of why.
            </p>

            <div className="mt-10 flex flex-wrap items-center justify-center gap-3">
              <Link
                href="/signup"
                className="rounded-lg bg-teal-400 px-6 py-3 text-sm font-semibold uppercase tracking-widest text-slate-950 transition-colors hover:bg-teal-300"
                style={mono}
              >
                Create account
              </Link>
              <Link
                href="/login"
                className="rounded-lg border border-teal-500/30 px-6 py-3 text-sm font-semibold uppercase tracking-widest text-teal-300 transition-colors hover:bg-teal-500/10"
                style={mono}
              >
                Sign in
              </Link>
              <Link
                href="#connect"
                className="px-3 py-3 text-sm font-semibold uppercase tracking-widest text-slate-400 transition-colors hover:text-teal-300"
                style={mono}
              >
                How to connect →
              </Link>
            </div>

            <p className="mt-6 text-xs text-slate-600" style={mono}>
              Wallet or email · Execution intent is recorded, live order routing is not wired
            </p>
          </div>
        </section>

        {/* ─── Scroll constellation ─── */}
        <ScrollConstellation />

        {/* ─── Pillars ─── */}
        <section
          aria-labelledby="pillars-heading"
          className="border-t border-teal-500/10 px-6 py-24"
        >
          <div className="mx-auto max-w-5xl">
            <h2
              id="pillars-heading"
              className="text-3xl font-semibold tracking-tight text-white sm:text-4xl"
            >
              What the rules actually guarantee
            </h2>
            <div className="mt-12 grid gap-8 sm:grid-cols-3">
              {PILLARS.map((p) => (
                <div key={p.title}>
                  <div className="dp-hex h-6 w-6 bg-teal-400" aria-hidden="true" />
                  <h3 className="mt-5 text-base font-semibold text-white">
                    {p.title}
                  </h3>
                  <p className="mt-3 text-sm leading-relaxed text-slate-400">
                    {p.body}
                  </p>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* ─── Plug-in guide ─── */}
        <TerminalPlugGuide />

        {/* ─── Closing ─── */}
        <section className="border-t border-teal-500/10 px-6 py-24">
          <div className="mx-auto max-w-2xl text-center">
            <h2 className="text-3xl font-semibold tracking-tight text-white sm:text-4xl">
              Start with the rules, not the trade
            </h2>
            <p className="mt-4 text-slate-400">
              Read the rulebook before you connect anything. It states what the
              protocol will refuse to do on your behalf.
            </p>
            <div className="mt-8 flex flex-wrap items-center justify-center gap-3">
              <Link
                href="/signup"
                className="rounded-lg bg-teal-400 px-6 py-3 text-sm font-semibold uppercase tracking-widest text-slate-950 transition-colors hover:bg-teal-300"
                style={mono}
              >
                Create account
              </Link>
              <Link
                href="/rules"
                className="rounded-lg border border-teal-500/30 px-6 py-3 text-sm font-semibold uppercase tracking-widest text-teal-300 transition-colors hover:bg-teal-500/10"
                style={mono}
              >
                Read the base rules
              </Link>
            </div>
          </div>
        </section>
      </main>

      {/* ─── Footer ─── */}
      <footer className="border-t border-teal-500/10 bg-black/40 px-8 py-8">
        <div className="mx-auto flex max-w-5xl flex-col items-center justify-between gap-6 md:flex-row">
          <span
            className="text-lg font-extrabold uppercase italic tracking-tighter text-white"
            style={mono}
          >
            Donate<span className="text-teal-400">.Protocol</span>
          </span>
          <div
            className="flex gap-8 text-[10px] uppercase tracking-widest text-slate-500"
            style={mono}
          >
            <Link href="/rules" className="transition-colors hover:text-teal-400">
              Base rules
            </Link>
            <Link href="/transparency" className="transition-colors hover:text-teal-400">
              Security
            </Link>
            <Link href="/partner" className="transition-colors hover:text-teal-400">
              Partners
            </Link>
            <Link href="/waitlist" className="transition-colors hover:text-teal-400">
              Waitlist
            </Link>
          </div>
        </div>
      </footer>
    </div>
  )
}
