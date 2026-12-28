"use client"

import Link from "next/link"
import { usePrivy, useWallets } from "@privy-io/react-auth"
import { StableRampPanel } from "@/components/stable-ramp-panel"
import { DashboardShell } from "@/components/dashboard-shell"

const mono = { fontFamily: "var(--font-jetbrains), monospace" } as const

/**
 * Execution leg for the charity ramp.
 *
 * The planner at /dashboard/ramp projects tranches, impact and yield but never
 * touches a chain. This page is where a tranche is actually settled into a
 * stablecoin, using the wallet the user has already connected.
 *
 * The EVM provider comes from Privy's embedded or external wallet. A Solana
 * provider is not wired here yet: the app connects Solana through its own
 * wallet-adapter context rather than exposing a Wallet Standard provider
 * object, so passing one would mean guessing at an interface. The panel takes
 * it as a prop, so wiring it is a one-line change once that context exposes
 * the provider — until then the chain selector still offers Solana and the
 * panel reports plainly that no Solana wallet is connected rather than failing
 * obscurely.
 */
export default function StableRampPage() {
  const { ready, authenticated, login } = usePrivy()
  const { wallets } = useWallets()
  const evm = wallets?.[0]

  return (
    <DashboardShell>
      <div className="mx-auto max-w-4xl px-6 py-10">
        <div className="flex items-baseline justify-between gap-4">
          <h1 className="text-2xl font-semibold tracking-tight text-white">Stable ramp</h1>
          <Link
            href="/dashboard/ramp"
            className="text-[0.65rem] uppercase tracking-widest text-teal-400 hover:text-teal-300"
            style={mono}
          >
            ← Back to the planner
          </Link>
        </div>

        <p className="mt-3 max-w-2xl text-sm leading-relaxed text-slate-400">
          The planner models what a ramp should do. This settles one tranche of it
          for real, swapping into a stablecoin through Circle App Kit against your
          connected wallet.
        </p>

        <div className="mt-8">
          {!ready ? (
            <p className="text-sm text-slate-500">Loading wallet…</p>
          ) : !authenticated ? (
            <div className="rounded-2xl border border-teal-500/15 bg-[#0b1220] p-8">
              <p className="text-sm text-slate-400">
                Connect a wallet to settle a tranche. Nothing here holds a key —
                every swap is signed by your wallet.
              </p>
              <button
                type="button"
                onClick={() => login()}
                className="mt-5 rounded-lg bg-teal-400 px-5 py-2.5 text-xs font-semibold uppercase tracking-widest text-slate-950 hover:bg-teal-300"
                style={mono}
              >
                Connect wallet
              </button>
            </div>
          ) : (
            <StableRampPanel
              evmAddress={evm?.address}
              getEvmProvider={evm ? () => evm.getEthereumProvider() : undefined}
            />
          )}
        </div>
      </div>
    </DashboardShell>
  )
}
