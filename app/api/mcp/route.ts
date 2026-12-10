import { NextResponse } from "next/server"
import { DONATION_RAILS } from "@/lib/donations/rails"
import { INVARIANTS } from "@/lib/rules/trading-donation"
import { TRADE_MARKETS, LIVE_EXECUTION_WIRED } from "@/lib/trading/desk"
import { EXCHANGES } from "@/lib/exchanges/catalog"
import { TOOLS, type Writes } from "@/lib/mcp/catalog"

/**
 * MCP connection point.
 *
 * A discovery document for agents and for the humans wiring them up: where the
 * Donate Protocol MCP server listens, which tools it exposes, what each tool is
 * allowed to do, and — the part that matters most — which of them can move
 * money. The answer today is none, and this endpoint says so in a field rather
 * than in prose a client will not read.
 *
 * ## Why this is a descriptor and not the server
 *
 * The MCP server itself lives in `services/mcp-server` and speaks the protocol
 * over stdio or streamable HTTP. It is a separate process because MCP sessions
 * are long-lived and stateful, which is the opposite of what a serverless route
 * handler is good at. Rebuilding it inside Next would mean either pinning a
 * session to an instance or losing the session on every cold start.
 *
 * So this route does the one thing the web app is better placed to do: tell a
 * client how to reach that server, with the catalog and the capability limits
 * attached, generated from the same modules the app itself uses. A tool list
 * typed into a README drifts; this one cannot, because the rails and markets
 * below are the actual exports.
 *
 * ## Authentication, stated honestly
 *
 * The MCP server has no authentication. It serves demo data and simulations,
 * and `writes: "none"` on every tool is the reason that is tolerable rather
 * than negligent. `authentication.required` is therefore `false` and
 * `authentication.note` says what must change before a tool that moves funds
 * is added: per-user credentials on the transport, not an allow-list of
 * callers.
 *
 * Nothing user-specific is returned, and this handler does not read the
 * request at all — not the session cookie, not a header — so the document is
 * byte-identical for every caller. That is deliberate and load-bearing. An
 * earlier version echoed the resolved user id back "for correlation", which
 * made a public, unauthenticated discovery document vary by session while
 * declaring neither `Cache-Control: no-store` nor `Vary: Cookie`; a shared
 * cache in front of it could then serve one user's identifier to another. The
 * echo had no reader, so it is gone rather than papered over with a cache
 * header. `mcp-security-test.js` pins the property by asserting the response
 * is identical with no cookie and with two different sessions.
 *
 * No policy, credential or connection detail appears in the body either — a
 * discovery document that is useful to an unauthorized agent must not also be
 * a disclosure.
 */

export const dynamic = "force-dynamic"

/** Where the MCP server listens. Overridable per deployment. */
const HTTP_URL = process.env.DONATE_MCP_HTTP_URL || "http://localhost:8787/mcp"
const STDIO_COMMAND = "pnpm --dir services/mcp-server start"


export async function GET() {
  return NextResponse.json({
    server: { name: "donate-protocol", version: "0.2.0", protocol: "mcp" },

    transports: [
      {
        kind: "stdio",
        /** For local agents and desktop hosts that spawn the server. */
        command: STDIO_COMMAND,
        clientConfig: {
          mcpServers: {
            "donate-protocol": {
              command: "pnpm",
              args: ["--dir", "services/mcp-server", "start"],
            },
          },
        },
      },
      {
        kind: "streamable-http",
        url: HTTP_URL,
        health: HTTP_URL.replace(/\/mcp$/, "/healthz"),
        /** For remote agents. Session id travels in the mcp-session-id header. */
        clientConfig: { mcpServers: { "donate-protocol": { url: HTTP_URL } } },
        configuredBy: "DONATE_MCP_HTTP_URL",
      },
    ],

    authentication: {
      required: false,
      note: "The MCP server is unauthenticated because every tool is read-only or writes a simulated record. Before any tool can move funds it needs per-user credentials carried on the transport and a per-user rate limit — an allow-list of callers would not be enough, since the tools act on a specific user's money.",
    },

    capabilities: {
      /** The honest headline: no tool on this server can move money. */
      canMoveFunds: false,
      liveExecutionWired: LIVE_EXECUTION_WIRED,
      writesByTool: TOOLS.reduce<Record<string, Writes>>((acc, t) => {
        acc[t.name] = t.writes
        return acc
      }, {}),
    },

    tools: TOOLS,
    toolCount: TOOLS.length,

    /** Context an agent would otherwise need a round trip per item to learn. */
    context: {
      donationRails: DONATION_RAILS.map((r) => ({
        id: r.id,
        label: r.label,
        custodian: r.custodian,
        settlement: r.settlement,
        source: r.source,
        needsExchange: r.needsExchange,
        tradeoff: r.tradeoff,
      })),
      invariants: INVARIANTS.map((i) => ({ code: i.code, statement: i.statement })),
      markets: TRADE_MARKETS.map((m) => m.id),
      exchanges: EXCHANGES.map((e) => ({ id: e.id, label: e.label, canValidate: e.canValidate })),
    },
  })
}
